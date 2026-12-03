// External looks & plugins on the render path: .cube LUTs, Lottie animations and OpenFX image effects.
// Preview uses the synchronous getters (showing the last result while new work is in flight);
// export and Claude's renderFrame use the async versions so every frame is exact.
const A = window.CFAnim;
const cf = window.cf;

export const hooks = { onUpdate: null, onError: null };
const update = () => hooks.onUpdate && hooks.onUpdate();
const reported = new Set();
function reportOnce(key, msg) {
  if (reported.has(key)) return;
  reported.add(key);
  if (hooks.onError) hooks.onError(msg);
}

// ------------------------------------------------------------------ LUT
const luts = new Map(); // path -> {lut} | {promise} | {error}

export function ensureLut(file) {
  let e = luts.get(file);
  if (!e) {
    e = {};
    e.promise = cf
      .loadLut(file)
      .then((lut) => {
        e.lut = prepareLut(lut);
        update();
        return e.lut;
      })
      .catch((err) => {
        e.error = err.message;
        reportOnce('lut:' + file, `LUT을 불러오지 못했습니다: ${err.message}`);
        return null;
      });
    luts.set(file, e);
  }
  return e.promise;
}

export function getLut(file) {
  if (!file) return null;
  const e = luts.get(file);
  if (!e) {
    ensureLut(file);
    return null;
  }
  return e.lut || null;
}

function prepareLut(lut) {
  const n = lut.size;
  // per channel: 8-bit input -> (lower index, weight)
  const idx = [], wt = [];
  for (let c = 0; c < 3; c++) {
    const i0 = new Uint16Array(256), w = new Float32Array(256);
    const lo = lut.min[c], span = lut.max[c] - lut.min[c] || 1;
    for (let v = 0; v < 256; v++) {
      const f = Math.max(0, Math.min(1, (v / 255 - lo) / span)) * (n - 1);
      const i = Math.min(n - 2, Math.floor(f));
      i0[v] = i;
      w[v] = f - i;
    }
    idx.push(i0);
    wt.push(w);
  }
  return { n, data: lut.data instanceof Float32Array ? lut.data : Float32Array.from(lut.data), idx, wt };
}

/** Apply a prepared LUT to RGBA pixels in place. amount 0..1 */
export function applyLut(d, L, amount) {
  const { n, data: T, idx, wt } = L;
  const sG = n * 3, sB = n * n * 3;
  const [ir, ig, ib] = idx, [wr, wg, wb] = wt;
  for (let p = 0; p < d.length; p += 4) {
    if (d[p + 3] === 0) continue;
    const r = d[p], g = d[p + 1], b = d[p + 2];
    const r0 = ir[r], g0 = ig[g], b0 = ib[b];
    const fr = wr[r], fg = wg[g], fb = wb[b];
    const o = r0 * 3 + g0 * sG + b0 * sB;
    for (let c = 0; c < 3; c++) {
      const c000 = T[o + c], c100 = T[o + 3 + c];
      const c010 = T[o + sG + c], c110 = T[o + sG + 3 + c];
      const c001 = T[o + sB + c], c101 = T[o + sB + 3 + c];
      const c011 = T[o + sG + sB + c], c111 = T[o + sG + sB + 3 + c];
      const x00 = c000 + (c100 - c000) * fr, x10 = c010 + (c110 - c010) * fr;
      const x01 = c001 + (c101 - c001) * fr, x11 = c011 + (c111 - c011) * fr;
      const y0 = x00 + (x10 - x00) * fg, y1 = x01 + (x11 - x01) * fg;
      const v = (y0 + (y1 - y0) * fb) * 255;
      const orig = d[p + c];
      d[p + c] = orig + (v - orig) * amount;
    }
  }
}

/** Make sure every LUT used in the project is loaded (export / renderFrame). */
export async function preloadLuts(project) {
  const files = new Set();
  for (const c of project.clips) for (const fx of c.effects || []) if (fx.type === 'lut' && fx.enabled && fx.params.file) files.add(fx.params.file);
  await Promise.all([...files].map(ensureLut));
}

// ------------------------------------------------------------------ Lottie
export class LottieSource {
  constructor(url, media) {
    this.media = media;
    this.canvas = document.createElement('canvas');
    this.canvas.width = media.width || 512;
    this.canvas.height = media.height || 512;
    this.anim = null;
    this.frame = -1;
    this.ready = fetch(url)
      .then((r) => r.json())
      .then((data) => {
        if (!window.lottie) throw new Error('lottie 모듈이 없습니다');
        this.anim = window.lottie.loadAnimation({
          renderer: 'canvas',
          loop: false,
          autoplay: false,
          animationData: data,
          rendererSettings: { context: this.canvas.getContext('2d'), clearCanvas: true, preserveAspectRatio: 'xMidYMid meet' },
        });
        // embedded images load asynchronously; redraw when they arrive
        this.anim.addEventListener('loaded_images', () => {
          this.frame = -1;
          update();
        });
        update();
      })
      .catch((err) => reportOnce('lottie:' + media.id, `Lottie 애니메이션을 불러오지 못했습니다: ${media.name} (${err.message})`));
  }
  /** Render source time `t` (seconds) and return the canvas, or null if not loaded yet */
  at(t) {
    if (!this.anim) return null;
    const fr = (this.media.lottie && this.media.lottie.fr) || this.media.fps || 30;
    const total = this.anim.totalFrames || 1;
    const f = Math.max(0, Math.min(total - 0.001, t * fr));
    if (Math.abs(f - this.frame) > 1e-4) {
      this.anim.goToAndStop(f, true);
      this.frame = f;
    }
    return this.canvas;
  }
}

// ------------------------------------------------------------------ OpenFX
export function ofxChain(clip) {
  return (clip.effects || []).filter((f) => f.enabled && f.type === 'ofx');
}

function ofxParams(clip, fx, lt) {
  const out = {};
  for (const k of Object.keys(fx.defaults || {})) {
    const v = A.propValue(clip, `fx.${fx.id}.${k}`, lt);
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

/** Size the plugin works at: the media fitted into the project frame (same for preview and export). */
function workSize(project, media) {
  const W = project.settings.width, H = project.settings.height;
  const mw = media.width || W, mh = media.height || H;
  const k = Math.min(1, Math.min(W / mw, H / mh));
  return { w: Math.max(2, Math.round(mw * k)), h: Math.max(2, Math.round(mh * k)) };
}

async function runChain(project, clip, media, chain, source, lt, size) {
  const { w, h } = size;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, 0, 0, w, h); // synchronous copy: the source may change while we wait
  const fps = project.settings.fps;
  for (const fx of chain) {
    const img = g.getImageData(0, 0, w, h);
    const res = await cf.ofxRender({
      plugin: fx.plugin,
      key: fx.id,
      time: Math.round(lt * fps),
      width: w,
      height: h,
      fps,
      params: ofxParams(clip, fx, lt),
      data: new Uint8Array(img.data.buffer),
    }).catch((e) => {
      throw new Error(String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    });
    const bytes = res.data instanceof Uint8Array ? res.data : new Uint8Array(res.data);
    img.data.set(bytes.subarray(0, img.data.length));
    g.putImageData(img, 0, 0);
  }
  return c;
}

function signature(clip, chain, lt, srcKey, size) {
  return JSON.stringify([srcKey, size.w, size.h, chain.map((fx) => [fx.id, fx.plugin, ofxParams(clip, fx, lt)])]);
}

const ofxState = new Map(); // clipId -> {sig, canvas, busy, wantSig}

/**
 * Preview: returns the processed frame if it is ready, otherwise the last processed frame
 * (or the raw source) and starts processing in the background.
 */
export function ofxPreview(project, clip, media, source, lt, srcKey) {
  const chain = ofxChain(clip);
  if (!chain.length || !source) return source;
  const size = workSize(project, media);
  const sig = signature(clip, chain, lt, srcKey, size);
  let st = ofxState.get(clip.id);
  if (!st) ofxState.set(clip.id, (st = { sig: null, canvas: null, busy: false }));
  if (st.sig === sig && st.canvas) return st.canvas;
  if (!st.busy && st.failedSig !== sig) {
    st.busy = true;
    runChain(project, clip, media, chain, source, lt, size)
      .then((c) => {
        st.canvas = c;
        st.sig = sig;
      })
      .catch((err) => {
        st.failedSig = sig;
        reportOnce('ofx:' + clip.id + err.message, `OpenFX: ${err.message}`);
      })
      .finally(() => {
        st.busy = false;
        update();
      });
  }
  return st.canvas || source;
}

/** Exact processing for export / renderFrame */
export async function ofxExact(project, clip, media, source, lt) {
  const chain = ofxChain(clip);
  if (!chain.length || !source) return source;
  return runChain(project, clip, media, chain, source, lt, workSize(project, media));
}

export function ofxForget(liveClipIds) {
  for (const id of ofxState.keys()) if (!liveClipIds.has(id)) ofxState.delete(id);
}
