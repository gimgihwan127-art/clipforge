// ClipForge main process: owns the project state, undo history, the local API and FFmpeg.
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const P = require('./project');
const media = require('./media');
const { Exporter } = require('./exporter');
const { startServer, configDir } = require('./server');
const { loadLut } = require('./lut');
const ofx = require('./ofx');

const isDev = !app.isPackaged;
let win = null;
let api = null;

const state = {
  project: P.createProject(),
  filePath: null,
  dirty: false,
  undo: [],
  redo: [],
  exportJob: null,
  lastClaudeActivity: 0,
};

// ---------------------------------------------------------------- helpers
function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function broadcast() {
  send('project', {
    project: state.project,
    filePath: state.filePath,
    dirty: state.dirty,
    canUndo: state.undo.length > 0,
    canRedo: state.redo.length > 0,
  });
  if (win) win.setTitle(`${state.dirty ? '● ' : ''}${state.project.name} — ClipForge`);
}

function pushUndo(label) {
  state.undo.push({ label, snapshot: JSON.stringify(state.project) });
  if (state.undo.length > 200) state.undo.shift();
  state.redo = [];
}

let reqId = 0;
const pending = new Map();
/** Ask the renderer to do something (render a frame, export, seek ...) */
function askRenderer(name, args, timeoutMs = 60000) {
  if (!win || win.isDestroyed()) return Promise.reject(new Error('편집기 창이 열려있지 않습니다'));
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`편집기 응답 시간 초과: ${name}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    win.webContents.send('renderer-request', { id, name, args });
  });
}
ipcMain.on('renderer-response', (_e, { id, ok, result, error }) => {
  const p = pending.get(id);
  if (!p) return;
  clearTimeout(p.timer);
  pending.delete(id);
  ok ? p.resolve(result) : p.reject(new Error(error));
});

function cacheUrl(file) {
  return file && api ? `http://127.0.0.1:${api.port}/cache?f=${encodeURIComponent(path.basename(file))}&token=${api.token}` : null;
}

async function importOne(file) {
  file = path.resolve(file);
  const existing = state.project.media.find((m) => m.path === file);
  if (existing) return existing;
  const info = await media.probe(file);
  const rec = { id: P.uid('media'), ...info };
  const [thumb, wave] = await Promise.all([media.thumbnail(info).catch(() => null), media.waveform(info).catch(() => null)]);
  rec.thumb = thumb ? path.basename(thumb) : null;
  rec.waveform = wave ? path.basename(wave) : null;
  return rec;
}

function mediaFile(mediaId) {
  const m = state.project.media.find((m) => m.id === mediaId);
  if (!m) throw new Error(`미디어를 찾을 수 없습니다: ${mediaId}`);
  return m.path;
}

async function saveTo(file) {
  if (!file) throw new Error('저장 경로가 필요합니다');
  if (!/\.cfproj$/i.test(file)) file += '.cfproj';
  fs.writeFileSync(file, JSON.stringify(state.project, null, 2), 'utf8');
  state.filePath = file;
  state.dirty = false;
  addRecent(file);
  broadcast();
  return { path: file };
}

function loadFrom(file) {
  const proj = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!proj || !Array.isArray(proj.clips) || !proj.settings) throw new Error('올바른 ClipForge 프로젝트 파일이 아닙니다');
  state.project = proj;
  state.filePath = file;
  state.dirty = false;
  state.undo = [];
  state.redo = [];
  addRecent(file);
  broadcast();
  const missing = proj.media.filter((m) => !fs.existsSync(m.path)).map((m) => m.path);
  return { path: file, missingMedia: missing };
}

function addRecent(file) {
  try {
    const f = path.join(configDir(), 'recent.json');
    let list = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : [];
    list = [file, ...list.filter((x) => x !== file)].slice(0, 10);
    fs.writeFileSync(f, JSON.stringify(list));
  } catch (_) {}
}

// ---------------------------------------------------------------- MCP / Claude integration info
function mcpScriptPath() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'mcp', 'clipforge-mcp.js');
  return path.join(__dirname, '..', '..', 'dist-mcp', 'clipforge-mcp.js');
}

function mcpLaunchConfig() {
  const script = mcpScriptPath();
  if (app.isPackaged) {
    return { command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' } };
  }
  return { command: 'node', args: [script], env: {} };
}

function claudeDesktopConfigPath() {
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  return path.join(os.homedir(), '.config', 'Claude', 'claude_desktop_config.json');
}

function integrationInfo() {
  const cfg = mcpLaunchConfig();
  const q = (s) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
  const envFlags = Object.entries(cfg.env).map(([k, v]) => `-e ${k}=${v} `).join('');
  return {
    desktopConfigPath: claudeDesktopConfigPath(),
    desktopSnippet: JSON.stringify({ mcpServers: { clipforge: cfg } }, null, 2),
    claudeCodeCommand: `claude mcp add clipforge ${envFlags}-- ${q(cfg.command)} ${cfg.args.map(q).join(' ')}`,
    scriptExists: fs.existsSync(cfg.args[0]),
    apiPort: api && api.port,
    lastClaudeActivity: state.lastClaudeActivity,
  };
}

function installClaudeDesktop() {
  const file = claudeDesktopConfigPath();
  let cfg = {};
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8');
    try {
      cfg = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      throw new Error(`기존 설정 파일을 읽을 수 없습니다 (JSON 오류): ${file}`);
    }
    fs.writeFileSync(file + '.bak', raw);
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  cfg.mcpServers = cfg.mcpServers || {};
  cfg.mcpServers.clipforge = mcpLaunchConfig();
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  return { path: file };
}

// ---------------------------------------------------------------- command dispatcher
// Both the UI (via IPC) and Claude (via MCP -> HTTP) call this. Same commands, same undo stack.
const READ_ONLY = new Set(['getProject', 'describeProject', 'getMediaInfo', 'exportStatus', 'renderFrame', 'getPlayhead', 'analyzeMedia', 'listCapabilities', 'integrationInfo', 'listPlugins']);

/** Validate / enrich effect arguments that need the file system or the plugin catalog. */
async function prepareEffectArgs(name, args) {
  if (name === 'addEffect' && args.type === 'ofx') {
    if (!args.plugin) throw new Error('plugin 인자(OpenFX 플러그인 ID)가 필요합니다. list_plugins로 확인하세요');
    await ofx.list();
    return { ...args, ofx: ofx.findPlugin(args.plugin) };
  }
  const file = args.params && args.params.file;
  if (file !== undefined && file !== '') {
    const fx = name === 'updateEffect' ? (state.project.clips.find((c) => c.id === args.clipId)?.effects || []).find((e) => e.id === args.effectId) : null;
    if (args.type === 'lut' || (fx && fx.type === 'lut')) {
      const abs = path.resolve(String(file));
      loadLut(abs); // throws with a readable message when the file is not a valid .cube
      return { ...args, params: { ...args.params, file: abs } };
    }
  }
  return args;
}

async function dispatch(name, args = {}, source = 'ui') {
  if (source === 'claude') {
    state.lastClaudeActivity = Date.now();
    if (!READ_ONLY.has(name)) send('activity', { source, name, args: summarizeArgs(args), at: Date.now() });
  }
  args = args || {};

  if (P.MUTATIONS[name]) {
    if (name === 'replaceProject') throw new Error('지원하지 않는 명령');
    if (name === 'addEffect' || name === 'updateEffect') args = await prepareEffectArgs(name, args);
    const before = JSON.stringify(state.project);
    try {
      const result = P.MUTATIONS[name](state.project, args);
      if (JSON.stringify(state.project) !== before) {
        state.undo.push({ label: name, snapshot: before });
        if (state.undo.length > 200) state.undo.shift();
        state.redo = [];
        state.dirty = true;
        broadcast();
      }
      return result;
    } catch (e) {
      state.project = JSON.parse(before);
      throw e;
    }
  }

  switch (name) {
    case 'getProject':
      return args.full ? state.project : P.describe(state.project);
    case 'describeProject':
      return P.describe(state.project);
    case 'listCapabilities': {
      const A = require('../shared/anim');
      return {
        effects: Object.fromEntries(Object.entries(A.EFFECTS).map(([k, v]) => [k, { label: v.label, params: Object.fromEntries(Object.entries(v.params).map(([pk, pv]) => [pk, { default: pv.def, min: pv.min, max: pv.max, type: pv.type || 'number' }])) }])),
        presets: A.PRESETS,
        transitions: A.TRANSITIONS,
        blendModes: A.BLEND_MODES,
        easings: Object.keys(A.EASINGS),
        keyframeProperties: [...Object.keys(A.TRANSFORM_PROPS), 'volume', 'pan (-100..100)', 'reveal (text only, 0-100)', 'textAnim (text animator progress 0-100)', 'timeRemap (video/Lottie: source seconds)', 'fx.<effectId>.<param>', 'mask.<maskId>.<x|y|width|height|feather|opacity|expansion|rotation>'],
        customEasing: 'cubic-bezier(x1,y1,x2,y2)',
        textAnimators: A.TEXT_ANIMATORS,
        trackMattes: A.MATTES,
        shapeKinds: ['rect', 'ellipse', 'polygon', 'star', 'solid'],
        layerKinds: ['null', 'adjustment'],
        exportFormats: ['mp4', 'webm', 'mov', 'gif', 'mp3', 'wav', 'm4a', 'png', 'jpg'],
        expressions: {
          variables: ['time', 'value', 'duration', 'inPoint', 'outPoint', 'fps', 'PI', 'E'],
          functions: ['wiggle(freq, amp[, octaves, ampMult])', 'loopOut(type)', 'loopIn(type)', 'linear(t,t1,t2,v1,v2)', 'ease(...)', 'easeIn(...)', 'easeOut(...)', 'valueAtTime(t)', 'random(a,b)', 'noise(x)', 'clamp(v,a,b)', 'sin/cos/tan/abs/min/max/round/floor/ceil/sqrt/pow/exp/log'],
          examples: ['wiggle(2, 25)', 'value + time*45', '100 + sin(time*2*PI)*10', "loopOut('pingpong')"],
        },
        notes: {
          lut: "add_effect type 'lut' with params.file = absolute path of a .cube file (3D or 1D), intensity 0-100",
          ofx: "OpenFX plugins: list_plugins, then add_effect type 'ofx' with plugin = plugin id (video/image clips only). Numeric params can be keyframed as fx.<effectId>.<param>",
          lottie: 'Lottie .json animations can be imported with import_media and used like video clips',
        },
      };
    }
    case 'importSubtitles': {
      const { parseSubtitles } = require('./subtitles');
      if (!args.path) throw new Error('path(.srt/.vtt 파일 경로)가 필요합니다');
      const items = parseSubtitles(fs.readFileSync(args.path, 'utf8'));
      const offset = Number(args.offset) || 0;
      return dispatch('addSubtitles', { items: items.map((it) => ({ ...it, start: it.start + offset, end: it.end + offset })), style: args.style, transform: args.transform, trackId: args.trackId }, 'internal');
    }
    case 'exportSubtitles': {
      const { toSrt, toVtt } = require('./subtitles');
      const p = state.project;
      let texts = p.clips.filter((c) => c.type === 'text' && !c.disabled);
      let trackId = args.trackId;
      if (!trackId) {
        const counts = {};
        for (const c of texts) counts[c.trackId] = (counts[c.trackId] || 0) + 1;
        trackId = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
      }
      texts = texts.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
      if (!texts.length) throw new Error('내보낼 텍스트(자막) 클립이 없습니다');
      const items = texts.map((c) => ({ text: c.text.content, start: c.start, end: c.start + c.duration }));
      if (!args.path) throw new Error('path가 필요합니다');
      fs.writeFileSync(args.path, /\.vtt$/i.test(args.path) ? toVtt(items) : toSrt(items), 'utf8');
      return { path: args.path, trackId, count: items.length };
    }
    case 'normalizeAudio': {
      const target = Math.min(0, Number(args.targetDb ?? -1));
      const ids = args.clipIds || [];
      const updates = [];
      for (const id of ids) {
        const c = state.project.clips.find((x) => x.id === id);
        if (!c || !c.mediaId) continue;
        const m = state.project.media.find((x) => x.id === c.mediaId);
        if (!m || !m.hasAudio) continue;
        const st = await media.volumeStats(m.path);
        if (st.maxDb === undefined || st.maxDb === null || !isFinite(st.maxDb)) continue;
        const vol = Math.max(1, Math.min(400, Math.round(100 * Math.pow(10, (target - st.maxDb) / 20))));
        updates.push({ clipId: id, patch: { volume: vol } });
      }
      if (!updates.length) throw new Error('정규화할 오디오 클립이 없습니다');
      await dispatch('updateClips', { updates }, 'internal');
      return { normalized: updates.map((u) => ({ clipId: u.clipId, volume: u.patch.volume })), targetDb: target };
    }
    case 'listPlugins':
      return ofx.list({ rescan: !!args.rescan });
    case 'setPluginFolders':
      return ofx.setUserDirs(args.folders);
    case 'newProject': {
      pushUndo('newProject');
      state.project = P.createProject(args);
      state.filePath = null;
      state.dirty = false;
      broadcast();
      return P.describe(state.project);
    }
    case 'undo':
    case 'redo': {
      const from = name === 'undo' ? state.undo : state.redo;
      const to = name === 'undo' ? state.redo : state.undo;
      const entry = from.pop();
      if (!entry) return { ok: false, message: name === 'undo' ? '실행 취소할 작업이 없습니다' : '다시 실행할 작업이 없습니다' };
      to.push({ label: entry.label, snapshot: JSON.stringify(state.project) });
      state.project = JSON.parse(entry.snapshot);
      state.dirty = true;
      broadcast();
      return { ok: true, label: entry.label };
    }
    case 'importMedia': {
      const paths = Array.isArray(args.paths) ? args.paths : [args.path].filter(Boolean);
      if (!paths.length) throw new Error('paths 배열이 필요합니다');
      const results = [];
      for (const f of paths) {
        try {
          const rec = await importOne(f);
          if (!state.project.media.includes(rec)) await dispatch('addMediaRecord', { media: rec }, 'internal');
          results.push({ id: rec.id, name: rec.name, type: rec.type, duration: rec.duration, width: rec.width, height: rec.height, hasAudio: rec.hasAudio });
        } catch (e) {
          results.push({ path: f, error: e.message });
        }
      }
      return results;
    }
    case 'getMediaInfo':
      return P.getMedia(state.project, args.mediaId);
    case 'analyzeMedia': {
      const file = mediaFile(args.mediaId);
      if (P.getMedia(state.project, args.mediaId).type === 'lottie') throw new Error('Lottie 애니메이션은 오디오/장면 분석 대상이 아닙니다');
      const out = {};
      const what = args.analyses || ['silence', 'scenes', 'loudness'];
      if (what.includes('silence')) out.silences = await media.detectSilence(file, { thresholdDb: args.silenceThresholdDb ?? -35, minDuration: args.minSilence ?? 0.5 });
      if (what.includes('scenes')) {
        const m = P.getMedia(state.project, args.mediaId);
        out.sceneChanges = m.type === 'video' ? await media.detectScenes(file, { threshold: args.sceneThreshold ?? 0.3 }) : [];
      }
      if (what.includes('loudness')) out.loudness = await media.volumeStats(file);
      return out;
    }
    case 'saveProject': {
      let file = args.saveAs ? null : args.path || state.filePath;
      if (!file && source === 'ui') {
        const r = await dialog.showSaveDialog(win, { defaultPath: `${state.project.name}.cfproj`, filters: [{ name: 'ClipForge Project', extensions: ['cfproj'] }] });
        if (r.canceled) return { canceled: true };
        file = r.filePath;
      }
      if (!file) file = path.join(os.homedir(), 'Documents', `${state.project.name}.cfproj`);
      return saveTo(file);
    }
    case 'openProject': {
      let file = args.path;
      if (!file && source === 'ui') {
        const r = await dialog.showOpenDialog(win, { filters: [{ name: 'ClipForge Project', extensions: ['cfproj'] }], properties: ['openFile'] });
        if (r.canceled) return { canceled: true };
        file = r.filePaths[0];
      }
      return loadFrom(file);
    }
    case 'renderFrame':
      return askRenderer('renderFrame', args, 30000);
    case 'seek':
    case 'play':
    case 'pause':
    case 'getPlayhead':
    case 'selectClips':
      return askRenderer(name, args);
    case 'exportVideo': {
      if (state.exportJob && state.exportJob.state === 'running') throw new Error('이미 내보내기가 진행 중입니다');
      let out = args.path;
      if (!out && source === 'ui') throw new Error('경로가 필요합니다');
      if (!out) out = path.join(os.homedir(), 'Videos', `${state.project.name}.mp4`);
      const dur = P.projectDuration(state.project);
      const pr = state.project;
      const useIO = args.useInOut !== false && args.start === undefined && args.end === undefined;
      const start = Math.max(0, args.start ?? (useIO && pr.inPoint != null ? pr.inPoint : 0));
      const end = Math.min(args.end ?? (useIO && pr.outPoint != null ? pr.outPoint : dur), dur);
      if (end - start <= 0) throw new Error('타임라인이 비어있습니다');
      const fmt = require('./exporter').formatOf({ ...args, path: out });
      if (['png', 'jpg', 'jpeg'].includes(fmt)) {
        // still frame export (Premiere "Export Frame")
        const t = args.time ?? start;
        const r = await askRenderer('renderFrame', { time: t, maxWidth: pr.settings.width, format: fmt === 'png' ? 'png' : 'jpeg' }, 60000);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, Buffer.from(r.data, 'base64'));
        state.exportJob = { state: 'done', path: out, progress: 1, startedAt: Date.now(), finishedAt: Date.now() };
        return { started: true, done: true, path: out, time: t, width: r.width, height: r.height };
      }
      state.exportJob = { state: 'running', path: out, progress: 0, startedAt: Date.now(), opts: { ...args, path: out, start, end } };
      askRenderer('startExport', state.exportJob.opts, 1000 * 60 * 60 * 6)
        .then(() => {
          state.exportJob.state = 'done';
          state.exportJob.progress = 1;
          state.exportJob.finishedAt = Date.now();
          send('export-status', state.exportJob);
        })
        .catch((e) => {
          state.exportJob.state = state.exportJob.state === 'cancelled' ? 'cancelled' : 'error';
          state.exportJob.error = e.message;
          send('export-status', state.exportJob);
        });
      return { started: true, path: out, duration: end - start };
    }
    case 'exportStatus':
      return state.exportJob ? { state: state.exportJob.state, path: state.exportJob.path, progress: +state.exportJob.progress.toFixed(3), error: state.exportJob.error, elapsedSec: Math.round(((state.exportJob.finishedAt || Date.now()) - state.exportJob.startedAt) / 1000) } : { state: 'idle' };
    case 'cancelExport':
      if (state.exportJob && state.exportJob.state === 'running') {
        state.exportJob.state = 'cancelled';
        if (currentExporter) currentExporter.cancel();
        send('export-cancel', {});
      }
      return { ok: true };
    case 'integrationInfo':
      return integrationInfo();
    case 'installClaudeDesktop':
      return installClaudeDesktop();
    case 'debugScreenshot': {
      if (!process.env.CLIPFORGE_DEBUG) throw new Error('debug only');
      const img = await win.webContents.capturePage();
      fs.writeFileSync(args.path, img.toPNG());
      return { path: args.path };
    }
    case 'debugEval':
      if (!process.env.CLIPFORGE_DEBUG) throw new Error('debug only');
      return win.webContents.executeJavaScript(args.code, true);
    default:
      throw new Error(`알 수 없는 명령: ${name}`);
  }
}

function summarizeArgs(args) {
  const s = JSON.stringify(args || {});
  return s.length > 160 ? s.slice(0, 157) + '…' : s;
}

// ---------------------------------------------------------------- IPC from renderer
ipcMain.handle('cmd', async (_e, name, args) => {
  try {
    return { ok: true, result: await dispatch(name, args, 'ui') };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('init', () => ({
  apiPort: api.port,
  token: api.token,
  platform: process.platform,
  version: app.getVersion(),
}));

ipcMain.handle('dialog:import', async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '미디어', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'json'] },
      { name: '모든 파일', extensions: ['*'] },
    ],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('dialog:exportPath', async (_e, defName, kind) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('videos'), defName || 'export.mp4'),
    filters: {
      gif: [{ name: 'GIF 애니메이션', extensions: ['gif'] }],
      mp3: [{ name: 'MP3 오디오', extensions: ['mp3'] }],
      wav: [{ name: 'WAV 오디오', extensions: ['wav'] }],
      png: [{ name: 'PNG 이미지', extensions: ['png'] }],
      jpg: [{ name: 'JPEG 이미지', extensions: ['jpg'] }],
      srt: [{ name: 'SRT 자막', extensions: ['srt'] }],
    }[kind] || [{ name: 'MP4 (H.264)', extensions: ['mp4'] }, { name: 'WebM (VP9)', extensions: ['webm'] }, { name: 'MOV', extensions: ['mov'] }],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('dialog:openFile', async (_e, { title, filters } = {}) => {
  const r = await dialog.showOpenDialog(win, { title, filters, properties: ['openFile'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:openFolder', async (_e, { title } = {}) => {
  const r = await dialog.showOpenDialog(win, { title, properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('lut:load', (_e, file) => loadLut(file));
ipcMain.handle('ofx:render', (_e, req) => ofx.render(req));
ipcMain.handle('shell:showItem', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('clipboard:write', (_e, text) => clipboard.writeText(text));

// Export frame pipe
let currentExporter = null;
ipcMain.handle('export:begin', (_e, opts) => {
  currentExporter = new Exporter(JSON.parse(JSON.stringify(state.project)), opts);
  currentExporter.start();
  return true;
});
ipcMain.handle('export:frame', async (_e, buf, progress) => {
  if (!currentExporter) throw new Error('내보내기가 시작되지 않았습니다');
  await currentExporter.writeFrame(Buffer.from(buf));
  if (state.exportJob) state.exportJob.progress = progress;
  return true;
});
ipcMain.handle('export:end', async (_e, cancel) => {
  const ex = currentExporter;
  currentExporter = null;
  if (!ex) return true;
  if (cancel) {
    ex.cancel();
    try { fs.unlinkSync(ex.opts.path); } catch (_) {}
    return true;
  }
  await ex.finish();
  return true;
});

// Export-time decoders (one per clip)
const { ClipDecoder } = require('./decoder');
const decoders = new Map();
ipcMain.handle('decode:open', (_e, key, opts) => {
  if (decoders.has(key)) decoders.get(key).close();
  const m = state.project.media.find((m) => m.id === opts.mediaId);
  if (!m) throw new Error('미디어 없음');
  decoders.set(key, new ClipDecoder({ ...opts, file: m.path }));
  return true;
});
ipcMain.handle('decode:next', async (_e, key) => {
  const d = decoders.get(key);
  if (!d) return null;
  return d.next();
});
ipcMain.handle('decode:close', (_e, key) => {
  const keys = key ? [key] : [...decoders.keys()];
  for (const k of keys) {
    const d = decoders.get(k);
    if (d) d.close();
    decoders.delete(k);
  }
  return true;
});

// ---------------------------------------------------------------- window
function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#16171b',
    title: 'ClipForge',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => broadcast());
  if (process.env.CLIPFORGE_DEBUG) win.webContents.on('console-message', (e) => console.log('[renderer]', e.message || e));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('close', (e) => {
    if (!state.dirty || state.forceQuit) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['저장', '저장 안 함', '취소'],
      defaultId: 0,
      cancelId: 2,
      message: '변경 사항을 저장할까요?',
    });
    if (choice === 2) e.preventDefault();
    else if (choice === 0) {
      e.preventDefault();
      dispatch('saveProject', {}, 'ui').then((r) => {
        if (!r.canceled) {
          state.forceQuit = true;
          win.close();
        }
      });
    }
  });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '파일',
      submenu: [
        { label: '새 프로젝트', accelerator: 'CmdOrCtrl+N', click: () => send('menu', 'new') },
        { label: '열기…', accelerator: 'CmdOrCtrl+O', click: () => send('menu', 'open') },
        { label: '저장', accelerator: 'CmdOrCtrl+S', click: () => send('menu', 'save') },
        { label: '다른 이름으로 저장…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('menu', 'saveAs') },
        { type: 'separator' },
        { label: '미디어 가져오기…', accelerator: 'CmdOrCtrl+I', click: () => send('menu', 'import') },
        { label: '내보내기…', accelerator: 'CmdOrCtrl+M', click: () => send('menu', 'export') },
        { type: 'separator' },
        { label: '자막 가져오기 (SRT/VTT)…', click: () => send('menu', 'importSrt') },
        { label: '자막 내보내기 (SRT)…', click: () => send('menu', 'exportSrt') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: '종료' },
      ],
    },
    {
      label: '편집',
      submenu: [
        { label: '실행 취소', accelerator: 'CmdOrCtrl+Z', click: () => send('menu', 'undo') },
        { label: '다시 실행', accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', click: () => send('menu', 'redo') },
        { type: 'separator' },
        { role: 'cut', label: '잘라내기' },
        { role: 'copy', label: '복사' },
        { role: 'paste', label: '붙여넣기' },
        { role: 'selectAll', label: '모두 선택' },
      ],
    },
    {
      label: '보기',
      submenu: [
        { role: 'reload', label: '새로 고침' },
        { role: 'toggleDevTools', label: '개발자 도구' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Claude',
      submenu: [{ label: 'Claude 연결 설정…', click: () => send('menu', 'claude') }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------- app lifecycle
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
    const f = argv.find((a) => /\.cfproj$/i.test(a));
    if (f) try { loadFrom(f); } catch (_) {}
  });

  app.whenReady().then(async () => {
    api = await startServer({
      dispatch,
      getMediaPath: (id) => {
        const m = state.project.media.find((m) => m.id === id);
        return m && m.path;
      },
      cacheDir: () => path.join(os.homedir(), '.clipforge', 'cache'),
    });
    buildMenu();
    createWindow();
    const f = process.argv.slice(1).find((a) => /\.cfproj$/i.test(a));
    if (f && fs.existsSync(f)) try { loadFrom(f); } catch (_) {}
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    ofx.shutdown();
    try {
      const f = path.join(configDir(), 'server.json');
      const info = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (info.pid === process.pid) fs.unlinkSync(f);
    } catch (_) {}
  });
}

module.exports = { dispatch, cacheUrl };
