// ClipForge OpenFX host (Node-API addon).
// Loads .ofx plugin bundles, implements the OFX host suites and renders RGBA frames through image-effect plugins.
// Runs inside a dedicated utility process so that a crashing plugin cannot take the editor down.
#define NAPI_VERSION 8
#include <node_api.h>

#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cfloat>
#include <climits>
#include <cmath>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#ifdef _WIN32
#include <windows.h>
#else
#include <dlfcn.h>
#endif

#include "ofxCore.h"
#include "ofxProperty.h"
#include "ofxImageEffect.h"
#include "ofxParam.h"
#include "ofxMemory.h"
#include "ofxMultiThread.h"
#include "ofxMessage.h"
#include "ofxProgress.h"
#include "ofxTimeLine.h"

// ============================================================ property sets
struct Prop {
  char type = 's';  // 'i' int, 'd' double, 's' string, 'p' pointer
  std::vector<int> i;
  std::vector<double> d;
  std::vector<std::string> s;
  std::vector<void*> p;
  int size() const { return type == 'i' ? (int)i.size() : type == 'd' ? (int)d.size() : type == 's' ? (int)s.size() : (int)p.size(); }
  void resize(int n) {
    if (type == 'i') i.resize(n, 0);
    else if (type == 'd') d.resize(n, 0.0);
    else if (type == 's') s.resize(n);
    else p.resize(n, nullptr);
  }
};

struct PropSet {
  std::map<std::string, Prop> props;
  Prop& ensure(const char* name, char type) {
    Prop& pr = props[name];
    if (pr.size() == 0 || pr.type != type) {
      if (pr.type != type) {
        Prop np; np.type = type;
        // keep numeric content when the plugin switches between int and double
        if (pr.type == 'i' && type == 'd') for (int v : pr.i) np.d.push_back(v);
        if (pr.type == 'd' && type == 'i') for (double v : pr.d) np.i.push_back((int)v);
        pr = np;
      }
    }
    return pr;
  }
  void setI(const char* n, std::vector<int> v) { Prop& p = props[n]; p = Prop(); p.type = 'i'; p.i = v; }
  void setD(const char* n, std::vector<double> v) { Prop& p = props[n]; p = Prop(); p.type = 'd'; p.d = v; }
  void setS(const char* n, std::vector<std::string> v) { Prop& p = props[n]; p = Prop(); p.type = 's'; p.s = v; }
  void setP(const char* n, std::vector<void*> v) { Prop& p = props[n]; p = Prop(); p.type = 'p'; p.p = v; }
  // only sets when absent (used for defaults)
  void defI(const char* n, std::vector<int> v) { if (!props.count(n)) setI(n, v); }
  void defD(const char* n, std::vector<double> v) { if (!props.count(n)) setD(n, v); }
  void defS(const char* n, std::vector<std::string> v) { if (!props.count(n)) setS(n, v); }
  void defP(const char* n, std::vector<void*> v) { if (!props.count(n)) setP(n, v); }
  const Prop* get(const char* n) const { auto it = props.find(n); return it == props.end() ? nullptr : &it->second; }
  std::string str(const char* n, const std::string& def = "") const { const Prop* p = get(n); return p && p->type == 's' && !p->s.empty() ? p->s[0] : def; }
  int integer(const char* n, int def = 0) const { const Prop* p = get(n); if (!p) return def; if (p->type == 'i' && !p->i.empty()) return p->i[0]; if (p->type == 'd' && !p->d.empty()) return (int)p->d[0]; return def; }
};

static PropSet* PS(OfxPropertySetHandle h) { return reinterpret_cast<PropSet*>(h); }
static OfxPropertySetHandle H(PropSet* p) { return reinterpret_cast<OfxPropertySetHandle>(p); }

static OfxStatus propSetPointer(OfxPropertySetHandle h, const char* n, int idx, void* v) {
  if (!h) return kOfxStatErrBadHandle; if (idx < 0) return kOfxStatErrBadIndex;
  Prop& p = PS(h)->ensure(n, 'p'); if (idx >= (int)p.p.size()) p.p.resize(idx + 1, nullptr); p.p[idx] = v; return kOfxStatOK;
}
static OfxStatus propSetString(OfxPropertySetHandle h, const char* n, int idx, const char* v) {
  if (!h) return kOfxStatErrBadHandle; if (idx < 0) return kOfxStatErrBadIndex;
  Prop& p = PS(h)->ensure(n, 's'); if (idx >= (int)p.s.size()) p.s.resize(idx + 1); p.s[idx] = v ? v : ""; return kOfxStatOK;
}
static OfxStatus propSetDouble(OfxPropertySetHandle h, const char* n, int idx, double v) {
  if (!h) return kOfxStatErrBadHandle; if (idx < 0) return kOfxStatErrBadIndex;
  Prop& p = PS(h)->ensure(n, 'd'); if (idx >= (int)p.d.size()) p.d.resize(idx + 1, 0.0); p.d[idx] = v; return kOfxStatOK;
}
static OfxStatus propSetInt(OfxPropertySetHandle h, const char* n, int idx, int v) {
  if (!h) return kOfxStatErrBadHandle; if (idx < 0) return kOfxStatErrBadIndex;
  Prop& p = PS(h)->ensure(n, 'i'); if (idx >= (int)p.i.size()) p.i.resize(idx + 1, 0); p.i[idx] = v; return kOfxStatOK;
}
static OfxStatus propSetPointerN(OfxPropertySetHandle h, const char* n, int c, void* const* v) { for (int k = 0; k < c; k++) { OfxStatus s = propSetPointer(h, n, k, v[k]); if (s) return s; } return kOfxStatOK; }
static OfxStatus propSetStringN(OfxPropertySetHandle h, const char* n, int c, const char* const* v) { if (h) { Prop& p = PS(h)->ensure(n, 's'); p.s.clear(); } for (int k = 0; k < c; k++) { OfxStatus s = propSetString(h, n, k, v[k]); if (s) return s; } return kOfxStatOK; }
static OfxStatus propSetDoubleN(OfxPropertySetHandle h, const char* n, int c, const double* v) { for (int k = 0; k < c; k++) { OfxStatus s = propSetDouble(h, n, k, v[k]); if (s) return s; } return kOfxStatOK; }
static OfxStatus propSetIntN(OfxPropertySetHandle h, const char* n, int c, const int* v) { for (int k = 0; k < c; k++) { OfxStatus s = propSetInt(h, n, k, v[k]); if (s) return s; } return kOfxStatOK; }

static OfxStatus lookup(OfxPropertySetHandle h, const char* n, int idx, Prop*& out) {
  if (!h) return kOfxStatErrBadHandle;
  auto it = PS(h)->props.find(n);
  if (it == PS(h)->props.end()) return kOfxStatErrUnknown;
  if (idx < 0 || idx >= it->second.size()) return kOfxStatErrBadIndex;
  out = &it->second;
  return kOfxStatOK;
}
static OfxStatus propGetPointer(OfxPropertySetHandle h, const char* n, int idx, void** v) {
  Prop* p; OfxStatus s = lookup(h, n, idx, p); if (s) return s; if (p->type != 'p') return kOfxStatErrValue; *v = p->p[idx]; return kOfxStatOK;
}
static OfxStatus propGetString(OfxPropertySetHandle h, const char* n, int idx, char** v) {
  Prop* p; OfxStatus s = lookup(h, n, idx, p); if (s) return s; if (p->type != 's') return kOfxStatErrValue; *v = const_cast<char*>(p->s[idx].c_str()); return kOfxStatOK;
}
static OfxStatus propGetDouble(OfxPropertySetHandle h, const char* n, int idx, double* v) {
  Prop* p; OfxStatus s = lookup(h, n, idx, p); if (s) return s;
  if (p->type == 'd') *v = p->d[idx]; else if (p->type == 'i') *v = p->i[idx]; else return kOfxStatErrValue; return kOfxStatOK;
}
static OfxStatus propGetInt(OfxPropertySetHandle h, const char* n, int idx, int* v) {
  Prop* p; OfxStatus s = lookup(h, n, idx, p); if (s) return s;
  if (p->type == 'i') *v = p->i[idx]; else if (p->type == 'd') *v = (int)p->d[idx]; else return kOfxStatErrValue; return kOfxStatOK;
}
static OfxStatus propGetPointerN(OfxPropertySetHandle h, const char* n, int c, void** v) { for (int k = 0; k < c; k++) { OfxStatus s = propGetPointer(h, n, k, &v[k]); if (s) return s; } return kOfxStatOK; }
static OfxStatus propGetStringN(OfxPropertySetHandle h, const char* n, int c, char** v) { for (int k = 0; k < c; k++) { OfxStatus s = propGetString(h, n, k, &v[k]); if (s) return s; } return kOfxStatOK; }
static OfxStatus propGetDoubleN(OfxPropertySetHandle h, const char* n, int c, double* v) { for (int k = 0; k < c; k++) { OfxStatus s = propGetDouble(h, n, k, &v[k]); if (s) return s; } return kOfxStatOK; }
static OfxStatus propGetIntN(OfxPropertySetHandle h, const char* n, int c, int* v) { for (int k = 0; k < c; k++) { OfxStatus s = propGetInt(h, n, k, &v[k]); if (s) return s; } return kOfxStatOK; }
static OfxStatus propReset(OfxPropertySetHandle h, const char* n) { if (!h) return kOfxStatErrBadHandle; return PS(h)->props.count(n) ? kOfxStatOK : kOfxStatErrUnknown; }
static OfxStatus propGetDimension(OfxPropertySetHandle h, const char* n, int* c) {
  if (!h) return kOfxStatErrBadHandle; auto it = PS(h)->props.find(n); if (it == PS(h)->props.end()) return kOfxStatErrUnknown; *c = it->second.size(); return kOfxStatOK;
}

static OfxPropertySuiteV1 gPropSuite = {
  propSetPointer, propSetString, propSetDouble, propSetInt,
  propSetPointerN, propSetStringN, propSetDoubleN, propSetIntN,
  propGetPointer, propGetString, propGetDouble, propGetInt,
  propGetPointerN, propGetStringN, propGetDoubleN, propGetIntN,
  propReset, propGetDimension,
};

// ============================================================ host objects
struct Effect;

struct Param {
  std::string name, type;
  PropSet props;
  std::vector<double> dv;
  std::vector<int> iv;
  std::string sv;
};

struct ParamSet {
  PropSet props;
  std::vector<std::unique_ptr<Param>> list;
  std::map<std::string, Param*> byName;
  Effect* owner = nullptr;
};

struct Clip {
  std::string name;
  PropSet props;
  Effect* owner = nullptr;
};

struct Image {
  PropSet props;  // must stay first: the image handle is this PropSet
  std::vector<unsigned char> buf;
};

struct Plugin;

struct Effect {
  PropSet props;
  ParamSet params;
  std::map<std::string, std::unique_ptr<Clip>> clips;
  std::vector<std::string> clipOrder;
  Plugin* plugin = nullptr;
  bool instance = false;
  // render state
  Image* source = nullptr;
  Image* output = nullptr;
  std::vector<std::unique_ptr<Image>> extraImages;
  std::string message;
  double time = 0;
};

struct Bundle;
struct Plugin {
  OfxPlugin* ofx = nullptr;
  Bundle* bundle = nullptr;
  int index = 0;
  bool loaded = false, described = false;
  std::unique_ptr<Effect> desc;      // from kOfxActionDescribe
  std::unique_ptr<Effect> ctxDesc;   // from kOfxImageEffectActionDescribeInContext
  std::string context, error;
};

struct Bundle {
  void* lib = nullptr;
  std::string path;
  std::vector<std::unique_ptr<Plugin>> plugins;
};

static std::map<std::string, std::unique_ptr<Bundle>> gBundles;
static std::map<int, std::unique_ptr<Effect>> gInstances;
static int gNextInstance = 1;
static PropSet gHostProps;
static OfxHost gHost;
static std::string gLastMessage;

static Effect* EF(OfxImageEffectHandle h) { return reinterpret_cast<Effect*>(h); }

// ------------------------------------------------------------ defaults
static bool isValued(const std::string& t) {
  return t != kOfxParamTypeGroup && t != kOfxParamTypePage && t != kOfxParamTypePushButton;
}
static int dimsOf(const std::string& t) {
  if (t == kOfxParamTypeDouble2D || t == kOfxParamTypeInteger2D) return 2;
  if (t == kOfxParamTypeDouble3D || t == kOfxParamTypeInteger3D || t == kOfxParamTypeRGB) return 3;
  if (t == kOfxParamTypeRGBA) return 4;
  return 1;
}
static bool isIntType(const std::string& t) {
  return t == kOfxParamTypeInteger || t == kOfxParamTypeInteger2D || t == kOfxParamTypeInteger3D || t == kOfxParamTypeBoolean || t == kOfxParamTypeChoice;
}
static bool isDoubleType(const std::string& t) {
  return t == kOfxParamTypeDouble || t == kOfxParamTypeDouble2D || t == kOfxParamTypeDouble3D || t == kOfxParamTypeRGB || t == kOfxParamTypeRGBA;
}
static bool isStringType(const std::string& t) {
  return t == kOfxParamTypeString || t == kOfxParamTypeCustom || t == "OfxParamTypeStrChoice";
}

static void paramDefaults(Param* p) {
  PropSet& ps = p->props;
  const std::string& t = p->type;
  int n = dimsOf(t);
  ps.setS(kOfxPropType, {kOfxTypeParameter});
  ps.setS(kOfxPropName, {p->name});
  ps.setS(kOfxParamPropType, {t});
  ps.defS(kOfxPropLabel, {p->name});
  ps.defS(kOfxPropShortLabel, {p->name});
  ps.defS(kOfxPropLongLabel, {p->name});
  ps.defI(kOfxParamPropSecret, {0});
  ps.defS(kOfxParamPropHint, {""});
  ps.defS(kOfxParamPropScriptName, {p->name});
  ps.defS(kOfxParamPropParent, {""});
  ps.defI(kOfxParamPropEnabled, {1});
  ps.defP(kOfxParamPropDataPtr, {nullptr});
  ps.defS(kOfxPropIcon, {"", ""});
  ps.defP(kOfxParamPropInteractV1, {nullptr});
  ps.defD(kOfxParamPropInteractSize, {0, 0});
  ps.defD(kOfxParamPropInteractSizeAspect, {1});
  ps.defI(kOfxParamPropInteractMinimumSize, {10, 10});
  ps.defI(kOfxParamPropInteractPreferedSize, {10, 10});
  ps.defI(kOfxParamPropHasHostOverlayHandle, {0});
  ps.defI(kOfxParamPropUseHostOverlayHandle, {0});
  if (t == kOfxParamTypeGroup) ps.defI(kOfxParamPropGroupOpen, {1});
  if (t == kOfxParamTypePage) ps.defS(kOfxParamPropPageChild, {});
  if (!isValued(t)) return;
  ps.defI(kOfxParamPropAnimates, {isStringType(t) || t == kOfxParamTypeBoolean || t == kOfxParamTypeChoice ? 0 : 1});
  ps.defI(kOfxParamPropIsAnimating, {0});
  ps.defI(kOfxParamPropIsAutoKeying, {0});
  ps.defI(kOfxParamPropPersistant, {1});
  ps.defI(kOfxParamPropEvaluateOnChange, {1});
  ps.defI(kOfxParamPropPluginMayWrite, {0});
  ps.defS(kOfxParamPropCacheInvalidation, {kOfxParamInvalidateValueChange});
  ps.defI(kOfxParamPropCanUndo, {1});
  if (isIntType(t)) {
    ps.defI(kOfxParamPropDefault, std::vector<int>(n, 0));
    if (t != kOfxParamTypeBoolean && t != kOfxParamTypeChoice) {
      ps.defI(kOfxParamPropMin, std::vector<int>(n, INT_MIN));
      ps.defI(kOfxParamPropMax, std::vector<int>(n, INT_MAX));
      ps.defI(kOfxParamPropDisplayMin, std::vector<int>(n, INT_MIN));
      ps.defI(kOfxParamPropDisplayMax, std::vector<int>(n, INT_MAX));
    }
    if (t == kOfxParamTypeChoice) ps.defS(kOfxParamPropChoiceOption, {});
  } else if (isDoubleType(t)) {
    ps.defD(kOfxParamPropDefault, std::vector<double>(n, 0.0));
    ps.defD(kOfxParamPropMin, std::vector<double>(n, -DBL_MAX));
    ps.defD(kOfxParamPropMax, std::vector<double>(n, DBL_MAX));
    ps.defD(kOfxParamPropDisplayMin, std::vector<double>(n, -DBL_MAX));
    ps.defD(kOfxParamPropDisplayMax, std::vector<double>(n, DBL_MAX));
    ps.defD(kOfxParamPropIncrement, {1});
    ps.defI(kOfxParamPropDigits, {2});
    ps.defS(kOfxParamPropDoubleType, {kOfxParamDoubleTypePlain});
    ps.defS(kOfxParamPropDefaultCoordinateSystem, {kOfxParamCoordinatesCanonical});
    ps.defI(kOfxParamPropShowTimeMarker, {0});
  } else if (isStringType(t)) {
    ps.defS(kOfxParamPropDefault, {""});
    ps.defS(kOfxParamPropStringMode, {kOfxParamStringIsSingleLine});
    ps.defI(kOfxParamPropStringFilePathExists, {1});
    if (t == kOfxParamTypeCustom) ps.defP(kOfxParamPropCustomInterpCallbackV1, {nullptr});
  }
  if (t == kOfxParamTypeRGB || t == kOfxParamTypeRGBA) ps.defS(kOfxParamPropDimensionLabel, t == kOfxParamTypeRGB ? std::vector<std::string>{"r", "g", "b"} : std::vector<std::string>{"r", "g", "b", "a"});
  else if (n == 2) ps.defS(kOfxParamPropDimensionLabel, {"x", "y"});
  else if (n == 3) ps.defS(kOfxParamPropDimensionLabel, {"x", "y", "z"});
}

static void resetParamValue(Param* p) {
  const Prop* d = p->props.get(kOfxParamPropDefault);
  int n = dimsOf(p->type);
  p->dv.assign(n, 0.0);
  p->iv.assign(n, 0);
  p->sv.clear();
  if (!d) return;
  for (int k = 0; k < n && k < d->size(); k++) {
    if (d->type == 'd') { p->dv[k] = d->d[k]; p->iv[k] = (int)d->d[k]; }
    if (d->type == 'i') { p->iv[k] = d->i[k]; p->dv[k] = d->i[k]; }
  }
  if (d->type == 's' && d->size()) p->sv = d->s[0];
}

static void effectDescriptorDefaults(Effect* e, Plugin* pl) {
  PropSet& ps = e->props;
  ps.defS(kOfxPropType, {kOfxTypeImageEffect});
  ps.defS(kOfxPropLabel, {""});
  ps.defS(kOfxPropShortLabel, {""});
  ps.defS(kOfxPropLongLabel, {""});
  ps.defS(kOfxPropPluginDescription, {""});
  ps.defS(kOfxImageEffectPluginPropGrouping, {""});
  ps.defS(kOfxImageEffectPropSupportedContexts, {});
  ps.defS(kOfxImageEffectPropSupportedPixelDepths, {});
  ps.defI(kOfxImageEffectPluginPropFieldRenderTwiceAlways, {1});
  ps.defI(kOfxImageEffectPropSupportsMultipleClipDepths, {0});
  ps.defI(kOfxImageEffectPropSupportsMultipleClipPARs, {0});
  ps.defS(kOfxImageEffectPluginRenderThreadSafety, {kOfxImageEffectRenderInstanceSafe});
  ps.defI(kOfxImageEffectPluginPropHostFrameThreading, {0});
  ps.defP(kOfxImageEffectPluginPropOverlayInteractV1, {nullptr});
  ps.defI(kOfxImageEffectPropSupportsMultiResolution, {1});
  ps.defI(kOfxImageEffectPropSupportsTiles, {1});
  ps.defI(kOfxImageEffectPropTemporalClipAccess, {0});
  ps.defI(kOfxImageEffectPluginPropSingleInstance, {0});
  ps.defS(kOfxImageEffectPropClipPreferencesSlaveParam, {});
  ps.defS("OfxImageEffectPropOpenGLRenderSupported", {"false"});
  ps.defS(kOfxPluginPropFilePath, {pl && pl->bundle ? pl->bundle->path : ""});
  e->params.owner = e;
}

static void clipDefaults(Clip* c) {
  PropSet& ps = c->props;
  ps.setS(kOfxPropType, {kOfxTypeClip});
  ps.setS(kOfxPropName, {c->name});
  ps.defS(kOfxPropLabel, {c->name});
  ps.defS(kOfxPropShortLabel, {c->name});
  ps.defS(kOfxPropLongLabel, {c->name});
  ps.defS(kOfxImageEffectPropSupportedComponents, {});
  ps.defI(kOfxImageEffectPropTemporalClipAccess, {0});
  ps.defI(kOfxImageClipPropOptional, {0});
  ps.defS(kOfxImageClipPropFieldExtraction, {kOfxImageFieldDoubled});
  ps.defI(kOfxImageClipPropIsMask, {0});
  ps.defI(kOfxImageEffectPropSupportsTiles, {1});
}

// ============================================================ messages
static OfxStatus messageV1(void* handle, const char* type, const char* id, const char* fmt, ...) {
  char buf[2048];
  va_list ap; va_start(ap, fmt); vsnprintf(buf, sizeof buf, fmt ? fmt : "", ap); va_end(ap);
  gLastMessage = std::string(type ? type : "") + ": " + buf;
  if (handle) EF((OfxImageEffectHandle)handle)->message = gLastMessage;
  if (type && !strcmp(type, kOfxMessageQuestion)) return kOfxStatReplyYes;
  return kOfxStatOK;
}
static OfxStatus setPersistentMessage(void* handle, const char* type, const char* id, const char* fmt, ...) {
  char buf[2048];
  va_list ap; va_start(ap, fmt); vsnprintf(buf, sizeof buf, fmt ? fmt : "", ap); va_end(ap);
  gLastMessage = std::string(type ? type : "") + ": " + buf;
  if (handle) EF((OfxImageEffectHandle)handle)->message = gLastMessage;
  return kOfxStatOK;
}
static OfxStatus clearPersistentMessage(void* handle) { if (handle) EF((OfxImageEffectHandle)handle)->message.clear(); return kOfxStatOK; }
static OfxMessageSuiteV1 gMsgSuiteV1 = {messageV1};
static OfxMessageSuiteV2 gMsgSuiteV2 = {messageV1, setPersistentMessage, clearPersistentMessage};

// ============================================================ memory
static OfxStatus memoryAlloc(void*, size_t n, void** out) { *out = malloc(n ? n : 1); return *out ? kOfxStatOK : kOfxStatErrMemory; }
static OfxStatus memoryFree(void* p) { free(p); return kOfxStatOK; }
static OfxMemorySuiteV1 gMemSuite = {memoryAlloc, memoryFree};

// ============================================================ multithread
static thread_local unsigned int tThreadIndex = 0;
static thread_local int tSpawned = 0;
static OfxStatus multiThread(OfxThreadFunctionV1 func, unsigned int n, void* arg) {
  if (n <= 1) { func(0, 1, arg); return kOfxStatOK; }
  std::vector<std::thread> ts;
  for (unsigned int k = 1; k < n; k++) ts.emplace_back([=] { tThreadIndex = k; tSpawned = 1; func(k, n, arg); });
  func(0, n, arg);
  for (auto& t : ts) t.join();
  return kOfxStatOK;
}
static OfxStatus numCPUs(unsigned int* n) { unsigned int c = std::thread::hardware_concurrency(); *n = c ? c : 1; return kOfxStatOK; }
static OfxStatus threadIndex(unsigned int* i) { *i = tThreadIndex; return kOfxStatOK; }
static int isSpawned() { return tSpawned; }
static OfxStatus mutexCreate(OfxMutexHandle* m, int count) {
  auto* mx = new std::recursive_mutex();
  for (int k = 0; k < count; k++) mx->lock();
  *m = reinterpret_cast<OfxMutexHandle>(mx);
  return kOfxStatOK;
}
static OfxStatus mutexDestroy(const OfxMutexHandle m) { delete reinterpret_cast<std::recursive_mutex*>(m); return kOfxStatOK; }
static OfxStatus mutexLock(const OfxMutexHandle m) { reinterpret_cast<std::recursive_mutex*>(m)->lock(); return kOfxStatOK; }
static OfxStatus mutexUnLock(const OfxMutexHandle m) { reinterpret_cast<std::recursive_mutex*>(m)->unlock(); return kOfxStatOK; }
static OfxStatus mutexTryLock(const OfxMutexHandle m) { return reinterpret_cast<std::recursive_mutex*>(m)->try_lock() ? kOfxStatOK : kOfxStatFailed; }
static OfxMultiThreadSuiteV1 gThreadSuite = {multiThread, numCPUs, threadIndex, isSpawned, mutexCreate, mutexDestroy, mutexLock, mutexUnLock, mutexTryLock};

// ============================================================ progress / timeline (minimal)
static OfxStatus progressStart(void*, const char*) { return kOfxStatOK; }
static OfxStatus progressUpdate(void*, double) { return kOfxStatOK; }
static OfxStatus progressEnd(void*) { return kOfxStatOK; }
static OfxProgressSuiteV1 gProgressSuite = {progressStart, progressUpdate, progressEnd};
static OfxStatus tlGetTime(void* h, double* t) { *t = h ? EF((OfxImageEffectHandle)h)->time : 0; return kOfxStatOK; }
static OfxStatus tlGotoTime(void*, double) { return kOfxStatOK; }
static OfxStatus tlGetBounds(void*, double* a, double* b) { *a = 0; *b = 1e7; return kOfxStatOK; }
static OfxTimeLineSuiteV1 gTimeLineSuite = {tlGetTime, tlGotoTime, tlGetBounds};

// ============================================================ parameters
static ParamSet* PSet(OfxParamSetHandle h) { return reinterpret_cast<ParamSet*>(h); }
static Param* PA(OfxParamHandle h) { return reinterpret_cast<Param*>(h); }

static OfxStatus paramDefine(OfxParamSetHandle set, const char* type, const char* name, OfxPropertySetHandle* props) {
  if (!set || !type || !name) return kOfxStatErrBadHandle;
  ParamSet* s = PSet(set);
  if (s->byName.count(name)) return kOfxStatErrExists;
  std::string t = type;
  static const char* known[] = {kOfxParamTypeInteger, kOfxParamTypeDouble, kOfxParamTypeBoolean, kOfxParamTypeChoice, kOfxParamTypeRGBA, kOfxParamTypeRGB,
    kOfxParamTypeDouble2D, kOfxParamTypeInteger2D, kOfxParamTypeDouble3D, kOfxParamTypeInteger3D, kOfxParamTypeString, kOfxParamTypeCustom,
    kOfxParamTypeGroup, kOfxParamTypePage, kOfxParamTypePushButton, "OfxParamTypeParametric", "OfxParamTypeStrChoice", "OfxParamTypeBytes"};
  bool ok = false;
  for (const char* k : known) if (t == k) ok = true;
  if (!ok) return kOfxStatErrUnknown;
  auto p = std::make_unique<Param>();
  p->name = name;
  p->type = t;
  paramDefaults(p.get());
  if (props) *props = H(&p->props);
  s->byName[name] = p.get();
  s->list.push_back(std::move(p));
  return kOfxStatOK;
}
static OfxStatus paramGetHandle(OfxParamSetHandle set, const char* name, OfxParamHandle* param, OfxPropertySetHandle* props) {
  if (!set) return kOfxStatErrBadHandle;
  auto it = PSet(set)->byName.find(name ? name : "");
  if (it == PSet(set)->byName.end()) return kOfxStatErrUnknown;
  if (param) *param = reinterpret_cast<OfxParamHandle>(it->second);
  if (props) *props = H(&it->second->props);
  return kOfxStatOK;
}
static OfxStatus paramSetGetPropertySet(OfxParamSetHandle set, OfxPropertySetHandle* props) { if (!set) return kOfxStatErrBadHandle; *props = H(&PSet(set)->props); return kOfxStatOK; }
static OfxStatus paramGetPropertySet(OfxParamHandle p, OfxPropertySetHandle* props) { if (!p) return kOfxStatErrBadHandle; *props = H(&PA(p)->props); return kOfxStatOK; }

static OfxStatus getValueV(Param* p, va_list ap) {
  const std::string& t = p->type;
  int n = dimsOf(t);
  if (isIntType(t)) { for (int k = 0; k < n; k++) { int* o = va_arg(ap, int*); if (o) *o = p->iv[k]; } return kOfxStatOK; }
  if (isDoubleType(t)) { for (int k = 0; k < n; k++) { double* o = va_arg(ap, double*); if (o) *o = p->dv[k]; } return kOfxStatOK; }
  if (isStringType(t)) { char** o = va_arg(ap, char**); if (o) *o = const_cast<char*>(p->sv.c_str()); return kOfxStatOK; }
  return kOfxStatErrUnsupported;
}
static OfxStatus setValueV(Param* p, va_list ap) {
  const std::string& t = p->type;
  int n = dimsOf(t);
  if (isIntType(t)) { for (int k = 0; k < n; k++) { p->iv[k] = va_arg(ap, int); p->dv[k] = p->iv[k]; } return kOfxStatOK; }
  if (isDoubleType(t)) { for (int k = 0; k < n; k++) { p->dv[k] = va_arg(ap, double); p->iv[k] = (int)p->dv[k]; } return kOfxStatOK; }
  if (isStringType(t)) { const char* s = va_arg(ap, const char*); p->sv = s ? s : ""; return kOfxStatOK; }
  return kOfxStatErrUnsupported;
}
static OfxStatus paramGetValue(OfxParamHandle h, ...) { if (!h) return kOfxStatErrBadHandle; va_list ap; va_start(ap, h); OfxStatus s = getValueV(PA(h), ap); va_end(ap); return s; }
static OfxStatus paramGetValueAtTime(OfxParamHandle h, OfxTime t, ...) { if (!h) return kOfxStatErrBadHandle; va_list ap; va_start(ap, t); OfxStatus s = getValueV(PA(h), ap); va_end(ap); return s; }
static OfxStatus paramGetDerivative(OfxParamHandle h, OfxTime t, ...) {
  if (!h) return kOfxStatErrBadHandle;
  Param* p = PA(h); int n = dimsOf(p->type);
  va_list ap; va_start(ap, t);
  if (isDoubleType(p->type)) for (int k = 0; k < n; k++) { double* o = va_arg(ap, double*); if (o) *o = 0; }
  va_end(ap); return kOfxStatOK;
}
static OfxStatus paramGetIntegral(OfxParamHandle h, OfxTime t1, OfxTime t2, ...) {
  if (!h) return kOfxStatErrBadHandle;
  Param* p = PA(h); int n = dimsOf(p->type);
  va_list ap; va_start(ap, t2);
  if (isDoubleType(p->type)) for (int k = 0; k < n; k++) { double* o = va_arg(ap, double*); if (o) *o = p->dv[k] * (t2 - t1); }
  va_end(ap); return kOfxStatOK;
}
static OfxStatus paramSetValue(OfxParamHandle h, ...) { if (!h) return kOfxStatErrBadHandle; va_list ap; va_start(ap, h); OfxStatus s = setValueV(PA(h), ap); va_end(ap); return s; }
static OfxStatus paramSetValueAtTime(OfxParamHandle h, OfxTime t, ...) { if (!h) return kOfxStatErrBadHandle; va_list ap; va_start(ap, t); OfxStatus s = setValueV(PA(h), ap); va_end(ap); return s; }
static OfxStatus paramGetNumKeys(OfxParamHandle h, unsigned int* n) { if (!h) return kOfxStatErrBadHandle; *n = 0; return kOfxStatOK; }
static OfxStatus paramGetKeyTime(OfxParamHandle, unsigned int, OfxTime*) { return kOfxStatErrBadIndex; }
static OfxStatus paramGetKeyIndex(OfxParamHandle, OfxTime, int, int*) { return kOfxStatFailed; }
static OfxStatus paramDeleteKey(OfxParamHandle, OfxTime) { return kOfxStatErrBadIndex; }
static OfxStatus paramDeleteAllKeys(OfxParamHandle) { return kOfxStatOK; }
static OfxStatus paramCopy(OfxParamHandle to, OfxParamHandle from, OfxTime, const OfxRangeD*) {
  if (!to || !from) return kOfxStatErrBadHandle;
  Param *a = PA(to), *b = PA(from);
  if (a->type != b->type) return kOfxStatErrValue;
  a->dv = b->dv; a->iv = b->iv; a->sv = b->sv; return kOfxStatOK;
}
static OfxStatus paramEditBegin(OfxParamSetHandle, const char*) { return kOfxStatOK; }
static OfxStatus paramEditEnd(OfxParamSetHandle) { return kOfxStatOK; }
static OfxParameterSuiteV1 gParamSuite = {
  paramDefine, paramGetHandle, paramSetGetPropertySet, paramGetPropertySet, paramGetValue, paramGetValueAtTime,
  paramGetDerivative, paramGetIntegral, paramSetValue, paramSetValueAtTime, paramGetNumKeys, paramGetKeyTime,
  paramGetKeyIndex, paramDeleteKey, paramDeleteAllKeys, paramCopy, paramEditBegin, paramEditEnd,
};

// ============================================================ image effect suite
static OfxStatus getPropertySet(OfxImageEffectHandle e, OfxPropertySetHandle* p) { if (!e) return kOfxStatErrBadHandle; *p = H(&EF(e)->props); return kOfxStatOK; }
static OfxStatus getParamSet(OfxImageEffectHandle e, OfxParamSetHandle* p) { if (!e) return kOfxStatErrBadHandle; *p = reinterpret_cast<OfxParamSetHandle>(&EF(e)->params); return kOfxStatOK; }
static OfxStatus clipDefine(OfxImageEffectHandle e, const char* name, OfxPropertySetHandle* props) {
  if (!e || !name) return kOfxStatErrBadHandle;
  Effect* ef = EF(e);
  if (!ef->clips.count(name)) {
    auto c = std::make_unique<Clip>();
    c->name = name;
    c->owner = ef;
    clipDefaults(c.get());
    ef->clipOrder.push_back(name);
    ef->clips[name] = std::move(c);
  }
  if (props) *props = H(&ef->clips[name]->props);
  return kOfxStatOK;
}
static OfxStatus clipGetHandle(OfxImageEffectHandle e, const char* name, OfxImageClipHandle* clip, OfxPropertySetHandle* props) {
  if (!e || !name) return kOfxStatErrBadHandle;
  auto it = EF(e)->clips.find(name);
  if (it == EF(e)->clips.end()) return kOfxStatErrUnknown;
  if (clip) *clip = reinterpret_cast<OfxImageClipHandle>(it->second.get());
  if (props) *props = H(&it->second->props);
  return kOfxStatOK;
}
static OfxStatus clipGetPropertySet(OfxImageClipHandle c, OfxPropertySetHandle* props) { if (!c) return kOfxStatErrBadHandle; *props = H(&reinterpret_cast<Clip*>(c)->props); return kOfxStatOK; }
static OfxStatus clipGetImage(OfxImageClipHandle ch, OfxTime, const OfxRectD*, OfxPropertySetHandle* img) {
  if (!ch) return kOfxStatErrBadHandle;
  Clip* c = reinterpret_cast<Clip*>(ch);
  Effect* e = c->owner;
  Image* im = nullptr;
  if (c->name == kOfxImageEffectOutputClipName) im = e->output;
  else if (c->name == kOfxImageEffectSimpleSourceClipName) im = e->source;
  if (!im) return kOfxStatFailed;
  *img = H(&im->props);
  return kOfxStatOK;
}
static OfxStatus clipReleaseImage(OfxPropertySetHandle) { return kOfxStatOK; }
static OfxStatus clipGetRegionOfDefinition(OfxImageClipHandle ch, OfxTime, OfxRectD* r) {
  if (!ch) return kOfxStatErrBadHandle;
  Clip* c = reinterpret_cast<Clip*>(ch);
  const Prop* sz = c->owner->props.get(kOfxImageEffectPropProjectSize);
  r->x1 = 0; r->y1 = 0;
  r->x2 = sz && sz->type == 'd' && sz->d.size() > 1 ? sz->d[0] : 0;
  r->y2 = sz && sz->type == 'd' && sz->d.size() > 1 ? sz->d[1] : 0;
  return kOfxStatOK;
}
static int effectAbort(OfxImageEffectHandle) { return 0; }
struct MemBlock { std::vector<unsigned char> data; };
static OfxStatus imageMemoryAlloc(OfxImageEffectHandle, size_t n, OfxImageMemoryHandle* h) { auto* m = new MemBlock(); m->data.resize(n ? n : 1); *h = reinterpret_cast<OfxImageMemoryHandle>(m); return kOfxStatOK; }
static OfxStatus imageMemoryFree(OfxImageMemoryHandle h) { delete reinterpret_cast<MemBlock*>(h); return kOfxStatOK; }
static OfxStatus imageMemoryLock(OfxImageMemoryHandle h, void** p) { if (!h) return kOfxStatErrBadHandle; *p = reinterpret_cast<MemBlock*>(h)->data.data(); return kOfxStatOK; }
static OfxStatus imageMemoryUnlock(OfxImageMemoryHandle) { return kOfxStatOK; }
static OfxImageEffectSuiteV1 gEffectSuite = {
  getPropertySet, getParamSet, clipDefine, clipGetHandle, clipGetPropertySet, clipGetImage, clipReleaseImage,
  clipGetRegionOfDefinition, effectAbort, imageMemoryAlloc, imageMemoryFree, imageMemoryLock, imageMemoryUnlock,
};

// ============================================================ host
static const void* fetchSuite(OfxPropertySetHandle, const char* name, int version) {
  if (!name) return nullptr;
  if (!strcmp(name, kOfxPropertySuite) && version == 1) return &gPropSuite;
  if (!strcmp(name, kOfxImageEffectSuite) && version == 1) return &gEffectSuite;
  if (!strcmp(name, kOfxParameterSuite) && version == 1) return &gParamSuite;
  if (!strcmp(name, kOfxMemorySuite) && version == 1) return &gMemSuite;
  if (!strcmp(name, kOfxMultiThreadSuite) && version == 1) return &gThreadSuite;
  if (!strcmp(name, kOfxMessageSuite) && version == 1) return &gMsgSuiteV1;
  if (!strcmp(name, kOfxMessageSuite) && version == 2) return &gMsgSuiteV2;
  if (!strcmp(name, kOfxProgressSuite) && version == 1) return &gProgressSuite;
  if (!strcmp(name, kOfxTimeLineSuite) && version == 1) return &gTimeLineSuite;
  return nullptr;
}

static void initHost() {
  static bool done = false;
  if (done) return;
  done = true;
  PropSet& h = gHostProps;
  h.setS(kOfxPropType, {kOfxTypeImageEffectHost});
  h.setS(kOfxPropName, {"app.clipforge.ClipForge"});
  h.setS(kOfxPropLabel, {"ClipForge"});
  h.setI(kOfxPropAPIVersion, {1, 4});
  h.setI(kOfxPropVersion, {1, 1, 0});
  h.setS(kOfxPropVersionLabel, {"1.1.0"});
  h.setI(kOfxImageEffectHostPropIsBackground, {0});
  h.setI(kOfxImageEffectPropSupportsOverlays, {0});
  h.setI(kOfxImageEffectPropSupportsMultiResolution, {0});
  h.setI(kOfxImageEffectPropSupportsTiles, {0});
  h.setI(kOfxImageEffectPropTemporalClipAccess, {0});
  h.setS(kOfxImageEffectPropSupportedComponents, {kOfxImageComponentRGBA});
  h.setS(kOfxImageEffectPropSupportedContexts, {kOfxImageEffectContextFilter, kOfxImageEffectContextGeneral});
  h.setS(kOfxImageEffectPropSupportedPixelDepths, {kOfxBitDepthByte, kOfxBitDepthFloat});
  h.setI(kOfxImageEffectPropSupportsMultipleClipDepths, {0});
  h.setI(kOfxImageEffectPropSupportsMultipleClipPARs, {0});
  h.setI(kOfxImageEffectPropSetableFrameRate, {0});
  h.setI(kOfxImageEffectPropSetableFielding, {0});
  h.setI(kOfxImageEffectInstancePropSequentialRender, {0});
  h.setI(kOfxParamHostPropSupportsCustomInteract, {0});
  h.setI(kOfxParamHostPropSupportsStringAnimation, {0});
  h.setI(kOfxParamHostPropSupportsChoiceAnimation, {0});
  h.setI("OfxParamHostPropSupportsStrChoiceAnimation", {0});
  h.setI("OfxParamHostPropSupportsStrChoice", {0});
  h.setI(kOfxParamHostPropSupportsBooleanAnimation, {0});
  h.setI(kOfxParamHostPropSupportsCustomAnimation, {0});
  h.setI("OfxParamHostPropSupportsParametricAnimation", {0});
  h.setI(kOfxParamHostPropMaxParameters, {-1});
  h.setI(kOfxParamHostPropMaxPages, {0});
  h.setI(kOfxParamHostPropPageRowColumnCount, {0, 0});
  h.setP(kOfxPropHostOSHandle, {nullptr});
  h.setS("OfxImageEffectPropOpenGLRenderSupported", {"false"});
  h.setS("OfxImageEffectPropCudaRenderSupported", {"false"});
  h.setS("OfxImageEffectPropCudaStreamSupported", {"false"});
  h.setS("OfxImageEffectPropMetalRenderSupported", {"false"});
  h.setS("OfxImageEffectPropOpenCLRenderSupported", {"false"});
  h.setI(kOfxImageEffectPropRenderQualityDraft, {0});
  h.setS(kOfxImageEffectHostPropNativeOrigin, {kOfxHostNativeOriginBottomLeft});
  gHost.host = H(&gHostProps);
  gHost.fetchSuite = fetchSuite;
}

// ============================================================ loading
typedef int (*GetNumFn)(void);
typedef OfxPlugin* (*GetPluginFn)(int);
typedef OfxStatus (*SetHostFn)(const OfxHost*);

static void* symbol(void* lib, const char* name) {
#ifdef _WIN32
  return (void*)GetProcAddress((HMODULE)lib, name);
#else
  return dlsym(lib, name);
#endif
}

static Bundle* openBundle(const std::string& path, std::string& err) {
  auto it = gBundles.find(path);
  if (it != gBundles.end()) return it->second.get();
  initHost();
#ifdef _WIN32
  int wl = MultiByteToWideChar(CP_UTF8, 0, path.c_str(), -1, nullptr, 0);
  std::wstring wpath(wl, 0);
  MultiByteToWideChar(CP_UTF8, 0, path.c_str(), -1, &wpath[0], wl);
  void* lib = (void*)LoadLibraryExW(wpath.c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
  if (!lib) { err = "LoadLibrary failed (code " + std::to_string(GetLastError()) + ")"; return nullptr; }
#else
  void* lib = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
  if (!lib) { const char* e = dlerror(); err = e ? e : "dlopen failed"; return nullptr; }
#endif
  auto b = std::make_unique<Bundle>();
  b->lib = lib;
  b->path = path;
  if (auto setHost = (SetHostFn)symbol(lib, "OfxSetHost")) setHost(&gHost);
  auto getNum = (GetNumFn)symbol(lib, "OfxGetNumberOfPlugins");
  auto getPlugin = (GetPluginFn)symbol(lib, "OfxGetPlugin");
  if (!getNum || !getPlugin) { err = "not an OFX plugin binary (missing OfxGetPlugin)"; return nullptr; }
  int n = getNum();
  for (int k = 0; k < n; k++) {
    auto pl = std::make_unique<Plugin>();
    pl->ofx = getPlugin(k);
    pl->bundle = b.get();
    pl->index = k;
    b->plugins.push_back(std::move(pl));
  }
  Bundle* raw = b.get();
  gBundles[path] = std::move(b);
  return raw;
}

static bool okStatus(OfxStatus s) { return s == kOfxStatOK || s == kOfxStatReplyDefault; }

static OfxStatus callAction(Plugin* pl, const char* action, const void* handle, PropSet* in, PropSet* out) {
  return pl->ofx->mainEntry(action, handle, in ? H(in) : nullptr, out ? H(out) : nullptr);
}

static bool describe(Plugin* pl) {
  if (pl->described) return pl->error.empty();
  pl->described = true;
  OfxPlugin* o = pl->ofx;
  if (!o || !o->pluginApi || strcmp(o->pluginApi, kOfxImageEffectPluginApi) != 0) { pl->error = "not an image effect plugin"; return false; }
  o->setHost(&gHost);
  OfxStatus s = callAction(pl, kOfxActionLoad, nullptr, nullptr, nullptr);
  if (!okStatus(s)) { pl->error = "load action failed (" + std::to_string(s) + ")"; return false; }
  pl->loaded = true;
  pl->desc = std::make_unique<Effect>();
  pl->desc->plugin = pl;
  effectDescriptorDefaults(pl->desc.get(), pl);
  s = callAction(pl, kOfxActionDescribe, pl->desc.get(), nullptr, nullptr);
  if (!okStatus(s)) { pl->error = "describe failed (" + std::to_string(s) + ")"; return false; }
  const Prop* ctx = pl->desc->props.get(kOfxImageEffectPropSupportedContexts);
  bool filter = false, general = false;
  if (ctx && ctx->type == 's') for (auto& c : ctx->s) { if (c == kOfxImageEffectContextFilter) filter = true; if (c == kOfxImageEffectContextGeneral) general = true; }
  if (!filter && !general) { pl->error = "plugin has no Filter/General context (generators/transitions are not supported yet)"; return false; }
  pl->context = filter ? kOfxImageEffectContextFilter : kOfxImageEffectContextGeneral;
  pl->ctxDesc = std::make_unique<Effect>();
  pl->ctxDesc->plugin = pl;
  pl->ctxDesc->props = pl->desc->props;  // spec: describe-in-context starts from the describe properties
  pl->ctxDesc->params.owner = pl->ctxDesc.get();
  pl->ctxDesc->props.setS(kOfxImageEffectPropContext, {pl->context});
  PropSet in;
  in.setS(kOfxImageEffectPropContext, {pl->context});
  s = callAction(pl, kOfxImageEffectActionDescribeInContext, pl->ctxDesc.get(), &in, nullptr);
  if (!okStatus(s)) { pl->error = "describeInContext failed (" + std::to_string(s) + ")"; return false; }
  if (!pl->ctxDesc->clips.count(kOfxImageEffectOutputClipName)) { pl->error = "plugin defines no Output clip"; return false; }
  return true;
}

static std::string chooseDepth(Plugin* pl) {
  const Prop* d = pl->ctxDesc->props.get(kOfxImageEffectPropSupportedPixelDepths);
  bool b = false, f = false;
  if (d && d->type == 's') for (auto& x : d->s) { if (x == kOfxBitDepthByte) b = true; if (x == kOfxBitDepthFloat) f = true; }
  if (b) return kOfxBitDepthByte;
  if (f) return kOfxBitDepthFloat;
  return kOfxBitDepthByte;
}

// ============================================================ instances & rendering
static void setInstanceGeometry(Effect* e, int w, int h, double fps) {
  e->props.setD(kOfxImageEffectPropProjectSize, {(double)w, (double)h});
  e->props.setD(kOfxImageEffectPropProjectOffset, {0, 0});
  e->props.setD(kOfxImageEffectPropProjectExtent, {(double)w, (double)h});
  e->props.setD(kOfxImageEffectPropProjectPixelAspectRatio, {1});
  e->props.setD(kOfxImageEffectPropFrameRate, {fps});
  for (auto& kv : e->clips) {
    PropSet& c = kv.second->props;
    c.setD(kOfxImageEffectPropFrameRate, {fps});
    c.setD(kOfxImageEffectPropUnmappedFrameRate, {fps});
  }
}

static Effect* createInstance(Plugin* pl, std::string& err) {
  auto e = std::make_unique<Effect>();
  e->plugin = pl;
  e->instance = true;
  e->props = pl->ctxDesc->props;
  e->params.owner = e.get();
  e->props.setS(kOfxImageEffectPropContext, {pl->context});
  e->props.setP(kOfxPropInstanceData, {nullptr});
  e->props.setI(kOfxImageEffectInstancePropSequentialRender, {0});
  e->props.setD(kOfxImageEffectInstancePropEffectDuration, {1e6});
  e->props.setI(kOfxPropIsInteractive, {0});
  e->props.setI("OfxImageEffectPropInAnalysis", {0});
  e->props.setP(kOfxImageEffectPropPluginHandle, {(void*)pl->ofx});
  std::string depth = chooseDepth(pl);
  for (auto& name : pl->ctxDesc->clipOrder) {
    auto c = std::make_unique<Clip>();
    c->name = name;
    c->owner = e.get();
    c->props = pl->ctxDesc->clips[name]->props;
    PropSet& ps = c->props;
    bool connected = name == kOfxImageEffectOutputClipName || name == kOfxImageEffectSimpleSourceClipName;
    ps.setS(kOfxImageEffectPropPixelDepth, {depth});
    ps.setS(kOfxImageEffectPropComponents, {connected ? kOfxImageComponentRGBA : kOfxImageComponentNone});
    ps.setS(kOfxImageClipPropUnmappedPixelDepth, {depth});
    ps.setS(kOfxImageClipPropUnmappedComponents, {connected ? kOfxImageComponentRGBA : kOfxImageComponentNone});
    ps.setS(kOfxImageEffectPropPreMultiplication, {kOfxImageUnPreMultiplied});
    ps.setD(kOfxImagePropPixelAspectRatio, {1});
    ps.setD(kOfxImageEffectPropFrameRange, {0, 1e6});
    ps.setD(kOfxImageEffectPropUnmappedFrameRange, {0, 1e6});
    ps.setS(kOfxImageClipPropFieldOrder, {kOfxImageFieldNone});
    ps.setI(kOfxImageClipPropConnected, {connected ? 1 : 0});
    ps.setI(kOfxImageClipPropContinuousSamples, {0});
    e->clipOrder.push_back(name);
    e->clips[name] = std::move(c);
  }
  for (auto& pd : pl->ctxDesc->params.list) {
    auto p = std::make_unique<Param>();
    p->name = pd->name;
    p->type = pd->type;
    p->props = pd->props;
    resetParamValue(p.get());
    e->params.byName[p->name] = p.get();
    e->params.list.push_back(std::move(p));
  }
  e->params.props = pl->ctxDesc->params.props;
  setInstanceGeometry(e.get(), 1920, 1080, 30);
  OfxStatus s = callAction(pl, kOfxActionCreateInstance, e.get(), nullptr, nullptr);
  if (!okStatus(s)) { err = "createInstance failed (" + std::to_string(s) + ")" + (e->message.empty() ? "" : ": " + e->message); return nullptr; }
  // clip preferences
  PropSet out;
  for (auto& name : e->clipOrder) {
    out.setS((std::string("OfxImageClipPropComponents_") + name).c_str(), {kOfxImageComponentRGBA});
    out.setS((std::string("OfxImageClipPropDepth_") + name).c_str(), {depth});
    out.setD((std::string("OfxImageClipPropPAR_") + name).c_str(), {1.0});
  }
  out.setD(kOfxImageEffectPropFrameRate, {30});
  out.setS(kOfxImageClipPropFieldOrder, {kOfxImageFieldNone});
  out.setS(kOfxImageEffectPropPreMultiplication, {kOfxImageUnPreMultiplied});
  out.setI(kOfxImageClipPropContinuousSamples, {0});
  out.setI(kOfxImageEffectFrameVarying, {0});
  s = callAction(pl, kOfxImageEffectActionGetClipPreferences, e.get(), nullptr, &out);
  if (okStatus(s)) {
    for (auto& name : e->clipOrder) {
      std::string d = out.str((std::string("OfxImageClipPropDepth_") + name).c_str(), depth);
      if (d == kOfxBitDepthByte || d == kOfxBitDepthFloat) e->clips[name]->props.setS(kOfxImageEffectPropPixelDepth, {d});
    }
    std::string pm = out.str(kOfxImageEffectPropPreMultiplication, kOfxImageUnPreMultiplied);
    e->clips[kOfxImageEffectOutputClipName]->props.setS(kOfxImageEffectPropPreMultiplication, {pm});
  }
  Effect* raw = e.get();
  int id = gNextInstance++;
  gInstances[id] = std::move(e);
  raw->time = id;  // temp storage of id, reset on render
  return raw;
}

static void fillImage(Image* im, int w, int h, const std::string& depth, const std::string& premult, const char* uid) {
  int bpc = depth == kOfxBitDepthFloat ? 4 : 1;
  int rowBytes = w * 4 * bpc;
  im->buf.assign((size_t)rowBytes * h, 0);
  PropSet& p = im->props;
  p.setS(kOfxPropType, {kOfxTypeImage});
  p.setS(kOfxImageEffectPropPixelDepth, {depth});
  p.setS(kOfxImageEffectPropComponents, {kOfxImageComponentRGBA});
  p.setS(kOfxImageEffectPropPreMultiplication, {premult});
  p.setD(kOfxImageEffectPropRenderScale, {1, 1});
  p.setD(kOfxImagePropPixelAspectRatio, {1});
  p.setP(kOfxImagePropData, {im->buf.data()});
  p.setI(kOfxImagePropBounds, {0, 0, w, h});
  p.setI(kOfxImagePropRegionOfDefinition, {0, 0, w, h});
  p.setI(kOfxImagePropRowBytes, {rowBytes});
  p.setS(kOfxImagePropField, {kOfxImageFieldNone});
  p.setS(kOfxImagePropUniqueIdentifier, {uid});
}

// ============================================================ N-API helpers
#define NAPI_CALL(env, call) do { if ((call) != napi_ok) { napi_throw_error(env, nullptr, "N-API call failed: " #call); return nullptr; } } while (0)

static std::string getString(napi_env env, napi_value v) {
  size_t len = 0;
  napi_get_value_string_utf8(env, v, nullptr, 0, &len);
  std::string s(len, 0);
  napi_get_value_string_utf8(env, v, &s[0], len + 1, &len);
  return s;
}
static napi_value mkStr(napi_env env, const std::string& s) { napi_value v; napi_create_string_utf8(env, s.c_str(), s.size(), &v); return v; }
static napi_value mkNum(napi_env env, double d) { napi_value v; napi_create_double(env, d, &v); return v; }
static napi_value mkBool(napi_env env, bool b) { napi_value v; napi_get_boolean(env, b, &v); return v; }
static void setNamed(napi_env env, napi_value obj, const char* k, napi_value v) { napi_set_named_property(env, obj, k, v); }
static napi_value propToJs(napi_env env, const Prop* p, bool forceArray = false) {
  if (!p) { napi_value u; napi_get_undefined(env, &u); return u; }
  int n = p->size();
  auto one = [&](int k) -> napi_value {
    if (p->type == 'i') return mkNum(env, p->i[k]);
    if (p->type == 'd') return mkNum(env, std::isfinite(p->d[k]) ? p->d[k] : (p->d[k] > 0 ? 1e308 : -1e308));
    if (p->type == 's') return mkStr(env, p->s[k]);
    napi_value u; napi_get_null(env, &u); return u;
  };
  if (n == 1 && !forceArray) return one(0);
  napi_value arr; napi_create_array_with_length(env, n, &arr);
  for (int k = 0; k < n; k++) napi_set_element(env, arr, k, one(k));
  return arr;
}
static void throwErr(napi_env env, const std::string& m) { napi_throw_error(env, nullptr, m.c_str()); }

static std::string shortType(const std::string& t) {
  if (t == kOfxParamTypeDouble) return "double";
  if (t == kOfxParamTypeInteger) return "int";
  if (t == kOfxParamTypeBoolean) return "bool";
  if (t == kOfxParamTypeChoice) return "choice";
  if (t == kOfxParamTypeRGB) return "rgb";
  if (t == kOfxParamTypeRGBA) return "rgba";
  if (t == kOfxParamTypeDouble2D) return "double2d";
  if (t == kOfxParamTypeInteger2D) return "int2d";
  if (t == kOfxParamTypeDouble3D) return "double3d";
  if (t == kOfxParamTypeInteger3D) return "int3d";
  if (t == kOfxParamTypeString) return "string";
  if (t == kOfxParamTypeGroup) return "group";
  if (t == kOfxParamTypePage) return "page";
  if (t == kOfxParamTypePushButton) return "button";
  if (t == kOfxParamTypeCustom) return "custom";
  return "other";
}

// listPlugins(binaryPath) -> [{index, id, major, minor, api}]
static napi_value ListPlugins(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  NAPI_CALL(env, napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  std::string err;
  Bundle* b = openBundle(getString(env, argv[0]), err);
  if (!b) { throwErr(env, err); return nullptr; }
  napi_value arr; napi_create_array(env, &arr);
  int k = 0;
  for (auto& pl : b->plugins) {
    napi_value o; napi_create_object(env, &o);
    setNamed(env, o, "index", mkNum(env, pl->index));
    setNamed(env, o, "id", mkStr(env, pl->ofx && pl->ofx->pluginIdentifier ? pl->ofx->pluginIdentifier : ""));
    setNamed(env, o, "api", mkStr(env, pl->ofx && pl->ofx->pluginApi ? pl->ofx->pluginApi : ""));
    setNamed(env, o, "major", mkNum(env, pl->ofx ? pl->ofx->pluginVersionMajor : 0));
    setNamed(env, o, "minor", mkNum(env, pl->ofx ? pl->ofx->pluginVersionMinor : 0));
    napi_set_element(env, arr, k++, o);
  }
  return arr;
}

static Plugin* findPlugin(napi_env env, napi_value pathV, napi_value idxV) {
  std::string err;
  Bundle* b = openBundle(getString(env, pathV), err);
  if (!b) { throwErr(env, err); return nullptr; }
  int32_t idx = 0;
  napi_get_value_int32(env, idxV, &idx);
  if (idx < 0 || idx >= (int)b->plugins.size()) { throwErr(env, "plugin index out of range"); return nullptr; }
  return b->plugins[idx].get();
}

// describePlugin(binaryPath, index) -> {label, group, description, context, depths, params:[...], clips:[...]}
static napi_value DescribePlugin(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2];
  NAPI_CALL(env, napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  Plugin* pl = findPlugin(env, argv[0], argv[1]);
  if (!pl) return nullptr;
  napi_value o; napi_create_object(env, &o);
  if (!describe(pl)) { setNamed(env, o, "error", mkStr(env, pl->error)); return o; }
  PropSet& d = pl->ctxDesc->props;
  setNamed(env, o, "label", mkStr(env, d.str(kOfxPropLabel, pl->ofx->pluginIdentifier)));
  setNamed(env, o, "group", mkStr(env, d.str(kOfxImageEffectPluginPropGrouping)));
  setNamed(env, o, "description", mkStr(env, d.str(kOfxPropPluginDescription)));
  setNamed(env, o, "context", mkStr(env, pl->context));
  setNamed(env, o, "depths", propToJs(env, d.get(kOfxImageEffectPropSupportedPixelDepths), true));
  napi_value clips; napi_create_array(env, &clips);
  int k = 0;
  for (auto& c : pl->ctxDesc->clipOrder) napi_set_element(env, clips, k++, mkStr(env, c));
  setNamed(env, o, "clips", clips);
  napi_value params; napi_create_array(env, &params);
  k = 0;
  for (auto& p : pl->ctxDesc->params.list) {
    napi_value po; napi_create_object(env, &po);
    PropSet& ps = p->props;
    setNamed(env, po, "name", mkStr(env, p->name));
    setNamed(env, po, "type", mkStr(env, shortType(p->type)));
    setNamed(env, po, "label", mkStr(env, ps.str(kOfxPropLabel, p->name)));
    setNamed(env, po, "hint", mkStr(env, ps.str(kOfxParamPropHint)));
    setNamed(env, po, "parent", mkStr(env, ps.str(kOfxParamPropParent)));
    setNamed(env, po, "secret", mkBool(env, ps.integer(kOfxParamPropSecret) != 0));
    setNamed(env, po, "enabled", mkBool(env, ps.integer(kOfxParamPropEnabled, 1) != 0));
    if (ps.get(kOfxParamPropDefault)) setNamed(env, po, "default", propToJs(env, ps.get(kOfxParamPropDefault)));
    if (ps.get(kOfxParamPropMin)) setNamed(env, po, "min", propToJs(env, ps.get(kOfxParamPropMin)));
    if (ps.get(kOfxParamPropMax)) setNamed(env, po, "max", propToJs(env, ps.get(kOfxParamPropMax)));
    if (ps.get(kOfxParamPropDisplayMin)) setNamed(env, po, "displayMin", propToJs(env, ps.get(kOfxParamPropDisplayMin)));
    if (ps.get(kOfxParamPropDisplayMax)) setNamed(env, po, "displayMax", propToJs(env, ps.get(kOfxParamPropDisplayMax)));
    if (ps.get(kOfxParamPropChoiceOption)) setNamed(env, po, "options", propToJs(env, ps.get(kOfxParamPropChoiceOption), true));
    if (ps.get(kOfxParamPropDoubleType)) setNamed(env, po, "doubleType", mkStr(env, ps.str(kOfxParamPropDoubleType)));
    napi_set_element(env, params, k++, po);
  }
  setNamed(env, o, "params", params);
  return o;
}

static int instanceIdOf(Effect* e) {
  for (auto& kv : gInstances) if (kv.second.get() == e) return kv.first;
  return 0;
}

// createInstance(binaryPath, index) -> id
static napi_value CreateInstance(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2];
  NAPI_CALL(env, napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  Plugin* pl = findPlugin(env, argv[0], argv[1]);
  if (!pl) return nullptr;
  if (!describe(pl)) { throwErr(env, pl->error); return nullptr; }
  std::string err;
  Effect* e = createInstance(pl, err);
  if (!e) { throwErr(env, err); return nullptr; }
  return mkNum(env, instanceIdOf(e));
}

static napi_value DestroyInstance(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1];
  NAPI_CALL(env, napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  int32_t id = 0; napi_get_value_int32(env, argv[0], &id);
  auto it = gInstances.find(id);
  if (it != gInstances.end()) {
    callAction(it->second->plugin, kOfxActionDestroyInstance, it->second.get(), nullptr, nullptr);
    gInstances.erase(it);
  }
  return mkBool(env, true);
}

// Apply a JS value to a parameter; returns true when it changed.
static bool applyParam(napi_env env, Param* p, napi_value v) {
  napi_valuetype t; napi_typeof(env, v, &t);
  int n = dimsOf(p->type);
  std::vector<double> nums;
  bool isArr = false; napi_is_array(env, v, &isArr);
  if (isArr) {
    uint32_t len = 0; napi_get_array_length(env, v, &len);
    for (uint32_t k = 0; k < len; k++) { napi_value e; napi_get_element(env, v, k, &e); double d = 0; napi_get_value_double(env, e, &d); nums.push_back(d); }
  } else if (t == napi_number) { double d; napi_get_value_double(env, v, &d); nums.push_back(d); }
  else if (t == napi_boolean) { bool b; napi_get_value_bool(env, v, &b); nums.push_back(b ? 1 : 0); }
  else if (t == napi_string) {
    std::string s = getString(env, v);
    if (isStringType(p->type)) { bool ch = s != p->sv; p->sv = s; return ch; }
    nums.push_back(atof(s.c_str()));
  } else return false;
  bool changed = false;
  for (int k = 0; k < n && k < (int)nums.size(); k++) {
    if (isIntType(p->type)) { int nv = (int)std::lround(nums[k]); if (nv != p->iv[k]) changed = true; p->iv[k] = nv; p->dv[k] = nv; }
    else if (isDoubleType(p->type)) { if (nums[k] != p->dv[k]) changed = true; p->dv[k] = nums[k]; p->iv[k] = (int)nums[k]; }
  }
  return changed;
}

static inline float clamp01(float v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

// render(id, {time, width, height, fps, params, data: Uint8Array RGBA top-down straight alpha}) -> {data, message}
static napi_value Render(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2];
  NAPI_CALL(env, napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  int32_t id = 0; napi_get_value_int32(env, argv[0], &id);
  auto it = gInstances.find(id);
  if (it == gInstances.end()) { throwErr(env, "unknown instance"); return nullptr; }
  Effect* e = it->second.get();
  Plugin* pl = e->plugin;
  napi_value opts = argv[1], v;
  double time = 0, fps = 30; int32_t w = 0, h = 0;
  napi_get_named_property(env, opts, "time", &v); napi_get_value_double(env, v, &time);
  napi_get_named_property(env, opts, "width", &v); napi_get_value_int32(env, v, &w);
  napi_get_named_property(env, opts, "height", &v); napi_get_value_int32(env, v, &h);
  napi_get_named_property(env, opts, "fps", &v); napi_get_value_double(env, v, &fps);
  if (w <= 0 || h <= 0) { throwErr(env, "bad size"); return nullptr; }
  void* srcData = nullptr; size_t srcLen = 0;
  napi_get_named_property(env, opts, "data", &v);
  napi_typedarray_type tt; napi_value ab; size_t off;
  if (napi_get_typedarray_info(env, v, &tt, &srcLen, &srcData, &ab, &off) != napi_ok || srcLen < (size_t)w * h * 4) { throwErr(env, "data must be a Uint8Array of width*height*4 bytes"); return nullptr; }
  e->time = time;
  e->message.clear();
  setInstanceGeometry(e, w, h, fps);

  // parameters -> instanceChanged for the ones that changed
  napi_value params; napi_get_named_property(env, opts, "params", &params);
  std::vector<std::string> changed;
  napi_valuetype pt; napi_typeof(env, params, &pt);
  if (pt == napi_object) {
    napi_value keys; napi_get_property_names(env, params, &keys);
    uint32_t nk = 0; napi_get_array_length(env, keys, &nk);
    for (uint32_t k = 0; k < nk; k++) {
      napi_value key, val; napi_get_element(env, keys, k, &key);
      std::string name = getString(env, key);
      napi_get_property(env, params, key, &val);
      auto pit = e->params.byName.find(name);
      if (pit != e->params.byName.end() && applyParam(env, pit->second, val)) changed.push_back(name);
    }
  }
  if (!changed.empty()) {
    PropSet r; r.setS(kOfxPropChangeReason, {kOfxChangeUserEdited});
    callAction(pl, kOfxActionBeginInstanceChanged, e, &r, nullptr);
    for (auto& name : changed) {
      PropSet in;
      in.setS(kOfxPropType, {kOfxTypeParameter});
      in.setS(kOfxPropName, {name});
      in.setS(kOfxPropChangeReason, {kOfxChangeUserEdited});
      in.setD(kOfxPropTime, {time});
      in.setD(kOfxImageEffectPropRenderScale, {1, 1});
      callAction(pl, kOfxActionInstanceChanged, e, &in, nullptr);
    }
    callAction(pl, kOfxActionEndInstanceChanged, e, &r, nullptr);
  }

  std::string inDepth = e->clips.count(kOfxImageEffectSimpleSourceClipName) ? e->clips[kOfxImageEffectSimpleSourceClipName]->props.str(kOfxImageEffectPropPixelDepth, kOfxBitDepthByte) : kOfxBitDepthByte;
  std::string outDepth = e->clips[kOfxImageEffectOutputClipName]->props.str(kOfxImageEffectPropPixelDepth, kOfxBitDepthByte);
  std::string outPremult = e->clips[kOfxImageEffectOutputClipName]->props.str(kOfxImageEffectPropPreMultiplication, kOfxImageUnPreMultiplied);
  Image src, out;
  fillImage(&src, w, h, inDepth, kOfxImageUnPreMultiplied, "clipforge-src");
  fillImage(&out, w, h, outDepth, outPremult, "clipforge-out");
  const unsigned char* in8 = static_cast<const unsigned char*>(srcData);
  // canvas rows are top-down, OFX rows are bottom-up
  for (int y = 0; y < h; y++) {
    const unsigned char* row = in8 + (size_t)(h - 1 - y) * w * 4;
    if (inDepth == kOfxBitDepthFloat) {
      float* dst = reinterpret_cast<float*>(src.buf.data()) + (size_t)y * w * 4;
      for (int x = 0; x < w * 4; x++) dst[x] = row[x] / 255.0f;
    } else memcpy(src.buf.data() + (size_t)y * w * 4, row, (size_t)w * 4);
  }
  e->source = &src;
  e->output = &out;

  PropSet seq;
  seq.setD(kOfxImageEffectPropFrameRange, {time, time});
  seq.setD(kOfxImageEffectPropFrameStep, {1});
  seq.setI(kOfxPropIsInteractive, {0});
  seq.setD(kOfxImageEffectPropRenderScale, {1, 1});
  seq.setI(kOfxImageEffectPropSequentialRenderStatus, {0});
  seq.setI(kOfxImageEffectPropInteractiveRenderStatus, {0});
  seq.setI(kOfxImageEffectPropRenderQualityDraft, {0});
  callAction(pl, kOfxImageEffectActionBeginSequenceRender, e, &seq, nullptr);
  PropSet rin;
  rin.setD(kOfxPropTime, {time});
  rin.setS(kOfxImageEffectPropFieldToRender, {kOfxImageFieldNone});
  rin.setI(kOfxImageEffectPropRenderWindow, {0, 0, w, h});
  rin.setD(kOfxImageEffectPropRenderScale, {1, 1});
  rin.setI(kOfxImageEffectPropSequentialRenderStatus, {0});
  rin.setI(kOfxImageEffectPropInteractiveRenderStatus, {0});
  rin.setI(kOfxImageEffectPropRenderQualityDraft, {0});
  rin.setI("OfxImageEffectPropOpenGLEnabled", {0});
  rin.setI("OfxImageEffectPropCudaEnabled", {0});
  rin.setI("OfxImageEffectPropMetalEnabled", {0});
  rin.setI("OfxImageEffectPropOpenCLEnabled", {0});
  OfxStatus s = callAction(pl, kOfxImageEffectActionRender, e, &rin, nullptr);
  callAction(pl, kOfxImageEffectActionEndSequenceRender, e, &seq, nullptr);
  e->source = nullptr;
  e->output = nullptr;
  if (s != kOfxStatOK) {
    throwErr(env, "render failed (status " + std::to_string(s) + ")" + (e->message.empty() ? "" : ": " + e->message));
    return nullptr;
  }

  napi_value result; napi_create_object(env, &result);
  void* outPtr = nullptr; napi_value outBuf;
  napi_create_buffer(env, (size_t)w * h * 4, &outPtr, &outBuf);
  unsigned char* o8 = static_cast<unsigned char*>(outPtr);
  bool premult = outPremult == kOfxImagePreMultiplied;
  for (int y = 0; y < h; y++) {
    unsigned char* dst = o8 + (size_t)(h - 1 - y) * w * 4;
    for (int x = 0; x < w; x++) {
      float r, g, b, a;
      if (outDepth == kOfxBitDepthFloat) {
        const float* px = reinterpret_cast<const float*>(out.buf.data()) + ((size_t)y * w + x) * 4;
        r = px[0]; g = px[1]; b = px[2]; a = px[3];
      } else {
        const unsigned char* px = out.buf.data() + ((size_t)y * w + x) * 4;
        r = px[0] / 255.f; g = px[1] / 255.f; b = px[2] / 255.f; a = px[3] / 255.f;
      }
      if (premult && a > 0) { r /= a; g /= a; b /= a; }
      dst[x * 4 + 0] = (unsigned char)std::lround(clamp01(r) * 255);
      dst[x * 4 + 1] = (unsigned char)std::lround(clamp01(g) * 255);
      dst[x * 4 + 2] = (unsigned char)std::lround(clamp01(b) * 255);
      dst[x * 4 + 3] = (unsigned char)std::lround(clamp01(a) * 255);
    }
  }
  setNamed(env, result, "data", outBuf);
  setNamed(env, result, "message", mkStr(env, e->message));
  return result;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor desc[] = {
    {"listPlugins", nullptr, ListPlugins, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"describePlugin", nullptr, DescribePlugin, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"createInstance", nullptr, CreateInstance, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"destroyInstance", nullptr, DestroyInstance, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"render", nullptr, Render, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
