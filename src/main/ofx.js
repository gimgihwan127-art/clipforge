// OpenFX plugin manager: finds .ofx bundles, keeps a catalog, and talks to the isolated worker process.
const { app, utilityProcess } = require('electron');
const fs = require('fs');
const path = require('path');
const { configDir } = require('./server');

const ARCH_DIRS = {
  win32: ['Win64', 'win64'],
  darwin: ['MacOS'],
  linux: process.arch === 'arm64' ? ['Linux-arm64', 'Linux-aarch64'] : ['Linux-x86-64', 'Linux-x86_64'],
};

function addonPath() {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'native', 'ofxhost.node')]
    : [
        path.join(__dirname, '..', '..', 'native', 'ofxhost', 'build', 'Release', 'ofxhost.node'),
        path.join(__dirname, '..', '..', 'build-native', 'ofxhost.node'),
      ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function settingsFile() {
  return path.join(configDir(), 'settings.json');
}
function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch (_) {
    return {};
  }
}
function writeSettings(patch) {
  const s = { ...readSettings(), ...patch };
  fs.mkdirSync(configDir(), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
  return s;
}

/** Standard OpenFX plugin folders for this OS (plus OFX_PLUGIN_PATH) */
function defaultDirs() {
  const dirs = [];
  if (process.env.OFX_PLUGIN_PATH) dirs.push(...process.env.OFX_PLUGIN_PATH.split(path.delimiter).filter(Boolean));
  if (process.platform === 'win32') {
    const common = process.env.CommonProgramFiles || 'C:\\Program Files\\Common Files';
    dirs.push(path.join(common, 'OFX', 'Plugins'));
  } else if (process.platform === 'darwin') {
    dirs.push('/Library/OFX/Plugins');
  } else {
    dirs.push('/usr/OFX/Plugins');
  }
  return dirs;
}

function pluginDirs() {
  const user = readSettings().ofxPaths || [];
  return { defaults: defaultDirs(), user, all: [...new Set([...defaultDirs(), ...user])] };
}

function findBundles(dir, depth = 0, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const full = path.join(dir, e.name);
    if (/\.ofx\.bundle$/i.test(e.name)) out.push(full);
    else if (depth < 3) findBundles(full, depth + 1, out);
  }
  return out;
}

function bundleBinary(bundle) {
  const name = path.basename(bundle).replace(/\.bundle$/i, ''); // Foo.ofx
  for (const arch of ARCH_DIRS[process.platform] || []) {
    const dir = path.join(bundle, 'Contents', arch);
    const exact = path.join(dir, name);
    if (fs.existsSync(exact)) return exact;
    try {
      const any = fs.readdirSync(dir).find((f) => /\.ofx$/i.test(f));
      if (any) return path.join(dir, any);
    } catch (_) {}
  }
  return null;
}

// ---------------------------------------------------------------- worker
class Worker {
  constructor() {
    this.proc = null;
    this.pending = new Map();
    this.seq = 0;
    this.current = null; // op being processed, for crash attribution
  }
  ensure() {
    if (this.proc) return;
    const addon = addonPath();
    if (!addon) throw new Error('OpenFX 호스트 모듈(ofxhost.node)이 이 빌드에 포함되어 있지 않습니다');
    this.proc = utilityProcess.fork(path.join(__dirname, 'ofx-worker.js'), [addon], { serviceName: 'ClipForge OpenFX Host', stdio: 'inherit' });
    this.proc.on('message', (m) => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      m.ok ? p.resolve(m.result) : p.reject(new Error(m.error));
    });
    this.proc.on('exit', (code) => {
      this.proc = null;
      const err = new Error(`OpenFX 플러그인이 비정상 종료되었습니다 (code ${code})`);
      err.crashed = true;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
    });
  }
  call(op, args, timeoutMs = 30000) {
    this.ensure();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`OpenFX 작업 시간 초과 (${op})`));
        this.kill(); // a hung plugin would block every later request
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.postMessage({ id, op, args });
    });
  }
  kill() {
    if (this.proc) this.proc.kill();
  }
}

const worker = new Worker();
let catalog = null;
const crashes = new Map(); // plugin id -> count

function catalogFile() {
  return path.join(configDir(), 'ofx-catalog.json');
}

function loadCatalog() {
  if (catalog) return catalog;
  try {
    catalog = JSON.parse(fs.readFileSync(catalogFile(), 'utf8'));
  } catch (_) {
    catalog = null;
  }
  return catalog;
}

/** Scan plugin folders. Each binary is described in the worker; a crash only marks that bundle as broken. */
async function scan({ force = false } = {}) {
  const prev = force ? null : loadCatalog();
  const prevBundles = new Map(((prev && prev.bundles) || []).map((b) => [b.binary, b]));
  const bundles = [];
  const plugins = [];
  const dirs = pluginDirs().all;
  for (const dir of dirs) {
    for (const bundle of findBundles(dir)) {
      const binary = bundleBinary(bundle);
      if (!binary) {
        bundles.push({ bundle, binary: null, error: `이 운영체제용 바이너리가 없습니다 (Contents/${(ARCH_DIRS[process.platform] || [])[0]})` });
        continue;
      }
      if (bundles.some((b) => b.binary === binary)) continue;
      let mtime = 0;
      try { mtime = fs.statSync(binary).mtimeMs; } catch (_) {}
      const cached = prevBundles.get(binary);
      if (cached && cached.mtime === mtime && !cached.crashed) {
        bundles.push(cached);
        plugins.push(...cached.plugins.map((p) => ({ ...p, binary })));
        continue;
      }
      const rec = { bundle, binary, mtime, plugins: [] };
      try {
        const list = await worker.call('scanBinary', { binary }, 20000);
        rec.plugins = list.map((p) => ({
          id: p.id,
          index: p.index,
          version: `${p.major}.${p.minor}`,
          label: p.label || p.id,
          group: p.group || '',
          description: p.description || '',
          context: p.context,
          params: (p.params || []).filter((x) => !x.secret),
          error: p.error,
        }));
      } catch (e) {
        rec.error = e.message;
        rec.crashed = !!e.crashed;
      }
      bundles.push(rec);
      plugins.push(...rec.plugins.map((p) => ({ ...p, binary })));
    }
  }
  catalog = { scannedAt: new Date().toISOString(), dirs, bundles, plugins };
  try {
    fs.mkdirSync(configDir(), { recursive: true });
    fs.writeFileSync(catalogFile(), JSON.stringify(catalog, null, 1));
  } catch (_) {}
  return catalog;
}

async function getCatalog() {
  return loadCatalog() || scan();
}

function findPlugin(id) {
  const c = loadCatalog();
  const p = c && c.plugins.find((x) => x.id === id && !x.error);
  if (!p) throw new Error(`OpenFX 플러그인을 찾을 수 없습니다: ${id} (플러그인 폴더를 확인하고 다시 검색하세요)`);
  return p;
}

/** Summary for the UI / Claude */
async function list({ rescan = false } = {}) {
  const c = rescan ? await scan({ force: true }) : await getCatalog();
  return {
    available: !!addonPath(),
    dirs: pluginDirs(),
    scannedAt: c.scannedAt,
    plugins: c.plugins.map((p) => ({ id: p.id, label: p.label, group: p.group, description: p.description, version: p.version, error: p.error, params: p.params })),
    problems: c.bundles.filter((b) => b.error).map((b) => ({ bundle: b.bundle, error: b.error })),
  };
}

async function render(req) {
  const p = findPlugin(req.plugin);
  if ((crashes.get(p.id) || 0) >= 2) throw new Error(`'${p.label}' 플러그인이 반복해서 충돌해 이번 실행에서는 비활성화했습니다`);
  try {
    return await worker.call('render', {
      key: req.key,
      binary: p.binary,
      index: p.index,
      time: req.time,
      width: req.width,
      height: req.height,
      fps: req.fps,
      params: req.params,
      data: req.data,
    });
  } catch (e) {
    if (e.crashed) crashes.set(p.id, (crashes.get(p.id) || 0) + 1);
    throw e;
  }
}

function setUserDirs(dirs) {
  writeSettings({ ofxPaths: [...new Set((dirs || []).map(String).filter(Boolean))] });
  return pluginDirs();
}

function shutdown() {
  worker.kill();
}

module.exports = { list, scan, render, findPlugin, setUserDirs, pluginDirs, addonPath, shutdown };
