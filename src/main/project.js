// Project model + pure editing commands. Every edit (UI or Claude via MCP) goes through here.
const { EFFECTS, PRESETS, TRANSFORM_PROPS, BLEND_MODES, TRANSITIONS, sortKeys, propValue } = require('../shared/anim');

const EPS = 1e-6;
let idCounter = 0;
function uid(prefix) {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36).slice(-5)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

function createProject(opts = {}) {
  return {
    version: 1,
    name: opts.name || '새 프로젝트',
    settings: {
      width: Math.round(opts.width || 1920),
      height: Math.round(opts.height || 1080),
      fps: opts.fps || 30,
      background: opts.background || '#000000',
    },
    media: [],
    tracks: [
      { id: 'V1', kind: 'video', name: 'V1', hidden: false, muted: false, locked: false },
      { id: 'V2', kind: 'video', name: 'V2', hidden: false, muted: false, locked: false },
      { id: 'V3', kind: 'video', name: 'V3', hidden: false, muted: false, locked: false },
      { id: 'A1', kind: 'audio', name: 'A1', hidden: false, muted: false, locked: false },
      { id: 'A2', kind: 'audio', name: 'A2', hidden: false, muted: false, locked: false },
    ],
    clips: [],
    markers: [],
  };
}

class CommandError extends Error {}
function fail(msg) {
  throw new CommandError(msg);
}

function num(v, name, { min = -Infinity, max = Infinity, optional = false } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    fail(`'${name}' 값이 필요합니다`);
  }
  const n = Number(v);
  if (!isFinite(n)) fail(`'${name}'은(는) 숫자여야 합니다`);
  return Math.min(max, Math.max(min, n));
}

function getClip(p, id) {
  const c = p.clips.find((c) => c.id === id);
  if (!c) fail(`클립을 찾을 수 없습니다: ${id}`);
  return c;
}
function getTrack(p, id) {
  const t = p.tracks.find((t) => t.id === id);
  if (!t) fail(`트랙을 찾을 수 없습니다: ${id}`);
  return t;
}
function getMedia(p, id) {
  const m = p.media.find((m) => m.id === id);
  if (!m) fail(`미디어를 찾을 수 없습니다: ${id}`);
  return m;
}

function projectDuration(p) {
  return p.clips.reduce((d, c) => Math.max(d, c.start + c.duration), 0);
}

function trackEnd(p, trackId) {
  return p.clips.filter((c) => c.trackId === trackId).reduce((d, c) => Math.max(d, c.start + c.duration), 0);
}

function overlaps(p, trackId, start, dur, ignoreIds = []) {
  return p.clips.some(
    (c) => c.trackId === trackId && !ignoreIds.includes(c.id) && start < c.start + c.duration - EPS && start + dur > c.start + EPS
  );
}

/** Pick a track of the given kind that has room at [start, start+dur); creates one if needed. */
function findFreeTrack(p, kind, start, dur) {
  for (const t of p.tracks.filter((t) => t.kind === kind)) {
    if (!overlaps(p, t.id, start, dur)) return t.id;
  }
  return addTrack(p, { kind }).id;
}

function addTrack(p, { kind = 'video', name } = {}) {
  if (!['video', 'audio'].includes(kind)) fail("kind는 'video' 또는 'audio'여야 합니다");
  const prefix = kind === 'video' ? 'V' : 'A';
  let n = 1;
  while (p.tracks.some((t) => t.id === prefix + n)) n++;
  const track = { id: prefix + n, kind, name: name || prefix + n, hidden: false, muted: false, locked: false };
  // keep video tracks first, ordered; audio after
  const idx = kind === 'video' ? p.tracks.filter((t) => t.kind === 'video').length : p.tracks.length;
  p.tracks.splice(idx, 0, track);
  return track;
}

function baseClip(p, fields) {
  return {
    id: uid('clip'),
    name: fields.name || '클립',
    type: fields.type,
    trackId: fields.trackId,
    start: fields.start,
    duration: fields.duration,
    in: fields.in || 0,
    speed: 1,
    volume: 100,
    transform: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100 },
    keyframes: {},
    effects: [],
    blendMode: 'normal',
    transitionIn: { type: 'none', duration: 0.5 },
    transitionOut: { type: 'none', duration: 0.5 },
    ...fields.extra,
  };
}

function applyClipPatch(p, clip, patch) {
  if (!patch || typeof patch !== 'object') return;
  const media = clip.mediaId ? p.media.find((m) => m.id === clip.mediaId) : null;
  if (patch.name !== undefined) clip.name = String(patch.name);
  if (patch.speed !== undefined) clip.speed = num(patch.speed, 'speed', { min: 0.1, max: 16 });
  if (patch.in !== undefined) clip.in = num(patch.in, 'in', { min: 0 });
  if (patch.start !== undefined) clip.start = num(patch.start, 'start', { min: 0 });
  if (patch.duration !== undefined) clip.duration = num(patch.duration, 'duration', { min: 1 / 120 });
  if (patch.volume !== undefined) clip.volume = num(patch.volume, 'volume', { min: 0, max: 400 });
  if (patch.trackId !== undefined) {
    const t = getTrack(p, patch.trackId);
    const needed = clip.type === 'media' && media && media.type === 'audio' ? 'audio' : clip.type === 'media' ? null : 'video';
    if (needed && t.kind !== needed) fail(`이 클립은 ${needed} 트랙에만 놓을 수 있습니다`);
    clip.trackId = t.id;
  }
  if (patch.blendMode !== undefined) {
    if (!BLEND_MODES.includes(patch.blendMode)) fail(`blendMode는 ${BLEND_MODES.join(', ')} 중 하나`);
    clip.blendMode = patch.blendMode;
  }
  if (patch.transform) {
    for (const [k, v] of Object.entries(patch.transform)) {
      if (!(k in TRANSFORM_PROPS)) fail(`알 수 없는 transform 속성: ${k}`);
      clip.transform[k] = num(v, k);
    }
  }
  for (const key of ['transitionIn', 'transitionOut']) {
    if (patch[key]) {
      const tr = { ...clip[key], ...patch[key] };
      if (!TRANSITIONS.includes(tr.type)) fail(`트랜지션 type은 ${TRANSITIONS.join(', ')} 중 하나`);
      tr.duration = num(tr.duration, 'duration', { min: 0.01, max: 60 });
      clip[key] = tr;
    }
  }
  if (patch.text && clip.text) Object.assign(clip.text, patch.text);
  if (patch.shape && clip.shape) Object.assign(clip.shape, patch.shape);
  if (patch.muted !== undefined) clip.muted = !!patch.muted;
  if (patch.shiftKeyframes) shiftKeyframes(clip, Number(patch.shiftKeyframes) || 0);
  // Clamp source range for media
  if (media && media.type !== 'image' && media.duration) {
    if (clip.in > media.duration - 0.01) clip.in = Math.max(0, media.duration - 0.01);
    const maxDur = (media.duration - clip.in) / clip.speed;
    if (clip.duration > maxDur + EPS) clip.duration = maxDur;
  }
}

function addClip(p, args) {
  const media = getMedia(p, args.mediaId);
  const speed = args.speed ? num(args.speed, 'speed', { min: 0.1, max: 16 }) : 1;
  const inPt = num(args.in ?? 0, 'in', { min: 0 });
  const available = media.type === 'image' ? Infinity : Math.max(0.01, (media.duration - inPt) / speed);
  let duration = args.duration !== undefined ? num(args.duration, 'duration', { min: 0.01 }) : media.type === 'image' ? 5 : available;
  duration = Math.min(duration, available);
  const kind = media.type === 'audio' ? 'audio' : 'video';
  let trackId = args.trackId;
  if (trackId) {
    const t = getTrack(p, trackId);
    if (media.type !== 'video' && t.kind !== kind) fail(`${media.name}은(는) ${kind} 트랙에 놓아야 합니다`);
  }
  let start = args.start;
  if (start === undefined || start === null) {
    start = trackId ? trackEnd(p, trackId) : trackEnd(p, p.tracks.find((t) => t.kind === kind).id);
  }
  start = num(start, 'start', { min: 0 });
  if (!trackId) trackId = findFreeTrack(p, kind, start, duration);
  const clip = baseClip(p, { type: 'media', name: media.name, trackId, start, duration, in: inPt, extra: { mediaId: media.id } });
  clip.speed = speed;
  if (args.overwrite !== false) clearRange(p, trackId, start, start + duration);
  p.clips.push(clip);
  applyClipPatch(p, clip, { ...args, mediaId: undefined, start: undefined, in: undefined, duration: undefined, trackId: undefined, speed: undefined });
  return clip;
}

const DEFAULT_TEXT = {
  content: '텍스트',
  font: 'Pretendard, "Noto Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif',
  size: 96,
  color: '#ffffff',
  weight: 700,
  italic: false,
  align: 'center',
  strokeColor: '#000000',
  strokeWidth: 0,
  bgColor: '',
  bgPadding: 24,
  lineHeight: 1.2,
  letterSpacing: 0,
  reveal: 100,
};

function addText(p, args) {
  const start = num(args.start ?? 0, 'start', { min: 0 });
  const duration = num(args.duration ?? 5, 'duration', { min: 0.01 });
  const trackId = args.trackId || findFreeTrack(p, 'video', start, duration);
  if (getTrack(p, trackId).kind !== 'video') fail('텍스트는 video 트랙에 놓아야 합니다');
  const text = { ...DEFAULT_TEXT, ...(args.style || {}), content: String(args.text ?? args.content ?? '텍스트') };
  const clip = baseClip(p, {
    type: 'text',
    name: text.content.slice(0, 20),
    trackId,
    start,
    duration,
    extra: { text },
  });
  if (args.overwrite) clearRange(p, trackId, start, start + duration);
  p.clips.push(clip);
  applyClipPatch(p, clip, { transform: args.transform, blendMode: args.blendMode, transitionIn: args.transitionIn, transitionOut: args.transitionOut });
  return clip;
}

function addShape(p, args) {
  const start = num(args.start ?? 0, 'start', { min: 0 });
  const duration = num(args.duration ?? 5, 'duration', { min: 0.01 });
  const trackId = args.trackId || findFreeTrack(p, 'video', start, duration);
  if (getTrack(p, trackId).kind !== 'video') fail('도형은 video 트랙에 놓아야 합니다');
  const shape = {
    kind: args.kind === 'ellipse' ? 'ellipse' : 'rect',
    width: 400,
    height: 400,
    fill: '#3b82f6',
    strokeColor: '#ffffff',
    strokeWidth: 0,
    radius: 0,
    ...(args.style || {}),
  };
  if (args.width) shape.width = num(args.width, 'width', { min: 1 });
  if (args.height) shape.height = num(args.height, 'height', { min: 1 });
  if (args.fill) shape.fill = args.fill;
  const clip = baseClip(p, { type: 'shape', name: shape.kind === 'ellipse' ? '원' : '사각형', trackId, start, duration, extra: { shape } });
  p.clips.push(clip);
  applyClipPatch(p, clip, { transform: args.transform, blendMode: args.blendMode });
  return clip;
}

/** Split clip at timeline time; returns [left, right]. */
function splitClip(p, { clipId, time }) {
  const c = getClip(p, clipId);
  time = num(time, 'time');
  if (time <= c.start + EPS || time >= c.start + c.duration - EPS) fail('분할 지점이 클립 범위 밖입니다');
  const right = JSON.parse(JSON.stringify(c));
  right.id = uid('clip');
  const cut = time - c.start;
  right.start = time;
  right.duration = c.duration - cut;
  right.in = c.in + cut * (c.speed || 1);
  c.duration = cut;
  // split keyframes
  right.keyframes = {};
  for (const [k, kfs] of Object.entries(c.keyframes || {})) {
    if (!kfs.length) continue;
    const vAtCut = propValue(c, k, cut);
    const leftK = kfs.filter((f) => f.t <= cut + EPS);
    const rightK = kfs.filter((f) => f.t >= cut - EPS).map((f) => ({ ...f, t: f.t - cut }));
    if (!leftK.length || leftK[leftK.length - 1].t < cut - EPS) leftK.push({ t: cut, v: vAtCut, ease: 'linear' });
    if (!rightK.length || rightK[0].t > EPS) rightK.unshift({ t: 0, v: vAtCut, ease: 'linear' });
    c.keyframes[k] = leftK;
    right.keyframes[k] = rightK;
  }
  c.transitionOut = { type: 'none', duration: c.transitionOut.duration };
  right.transitionIn = { type: 'none', duration: right.transitionIn.duration };
  p.clips.push(right);
  return [c, right];
}

/** Remove everything inside [a,b) on a track (Premiere "overwrite"). */
function clearRange(p, trackId, a, b) {
  for (const c of p.clips.filter((c) => c.trackId === trackId)) {
    const s = c.start, e = c.start + c.duration;
    if (e <= a + EPS || s >= b - EPS) continue;
    if (s >= a - EPS && e <= b + EPS) {
      p.clips.splice(p.clips.indexOf(c), 1);
    } else if (s < a && e > b) {
      const [, right] = splitClip(p, { clipId: c.id, time: b });
      c.duration = a - s;
      void right;
    } else if (s < a) {
      c.duration = a - s;
    } else {
      const cut = b - s;
      c.start = b;
      c.in += cut * (c.speed || 1);
      c.duration -= cut;
      shiftKeyframes(c, -cut);
    }
  }
}

function shiftKeyframes(c, dt) {
  for (const k of Object.keys(c.keyframes || {})) {
    c.keyframes[k] = c.keyframes[k].map((f) => ({ ...f, t: f.t + dt })).filter((f) => f.t >= -EPS);
  }
}

function deleteClips(p, { clipIds, ripple = false }) {
  if (!Array.isArray(clipIds)) clipIds = [clipIds];
  const removed = p.clips.filter((c) => clipIds.includes(c.id));
  if (!removed.length) fail('삭제할 클립이 없습니다');
  p.clips = p.clips.filter((c) => !clipIds.includes(c.id));
  if (ripple) {
    // close the gap on each affected track
    for (const r of removed.sort((a, b) => b.start - a.start)) {
      for (const c of p.clips) if (c.trackId === r.trackId && c.start >= r.start + r.duration - EPS) c.start -= r.duration;
    }
  }
  return { deleted: removed.map((c) => c.id) };
}

/** Remove a time range across tracks and pull everything after it left (ripple). Great for cutting silences. */
function removeRange(p, { start, end, trackIds }) {
  start = num(start, 'start', { min: 0 });
  end = num(end, 'end', { min: 0 });
  if (end <= start) fail('end는 start보다 커야 합니다');
  const tracks = trackIds && trackIds.length ? trackIds : p.tracks.map((t) => t.id);
  const len = end - start;
  for (const tid of tracks) {
    clearRange(p, tid, start, end);
    for (const c of p.clips) if (c.trackId === tid && c.start >= end - EPS) c.start -= len;
  }
  for (const m of p.markers) if (m.time >= end) m.time -= len;
  return { removed: len };
}

/** Remove many ranges at once (processed from last to first so times stay valid). */
function removeRanges(p, { ranges, trackIds }) {
  if (!Array.isArray(ranges) || !ranges.length) fail('ranges 배열이 필요합니다');
  const sorted = ranges.map((r) => ({ start: Number(r.start), end: Number(r.end) })).sort((a, b) => b.start - a.start);
  let total = 0;
  for (const r of sorted) {
    if (r.end > r.start) total += removeRange(p, { start: r.start, end: r.end, trackIds }).removed;
  }
  return { removedSeconds: total, count: sorted.length };
}

function setKeyframe(p, { clipId, property, time, value, ease = 'linear' }) {
  const c = getClip(p, clipId);
  validateProperty(c, property);
  const t = num(time, 'time', { min: 0 });
  const kfs = (c.keyframes[property] || []).filter((f) => Math.abs(f.t - t) > 1e-3);
  kfs.push({ t, v: typeof value === 'string' && !/^#/.test(value) ? Number(value) : value, ease });
  c.keyframes[property] = sortKeys(kfs);
  return c.keyframes[property];
}

function setKeyframes(p, { clipId, property, keyframes }) {
  const c = getClip(p, clipId);
  validateProperty(c, property);
  if (!Array.isArray(keyframes)) fail('keyframes 배열이 필요합니다');
  c.keyframes[property] = sortKeys(
    keyframes.map((k) => ({ t: num(k.time ?? k.t, 'time', { min: 0 }), v: k.value ?? k.v, ease: k.ease || 'linear' }))
  );
  if (!c.keyframes[property].length) delete c.keyframes[property];
  return c.keyframes[property] || [];
}

function removeKeyframe(p, { clipId, property, time }) {
  const c = getClip(p, clipId);
  if (time === undefined || time === null) {
    delete c.keyframes[property];
    return [];
  }
  const t = Number(time);
  c.keyframes[property] = (c.keyframes[property] || []).filter((f) => Math.abs(f.t - t) > 1e-3);
  if (!c.keyframes[property].length) delete c.keyframes[property];
  return c.keyframes[property] || [];
}

function validateProperty(c, property) {
  if (property in TRANSFORM_PROPS || property === 'volume') return;
  if (property === 'reveal' && c.type === 'text') return;
  const m = /^fx\.([^.]+)\.(.+)$/.exec(property || '');
  if (m) {
    const fx = c.effects.find((e) => e.id === m[1]);
    if (!fx) fail(`이펙트를 찾을 수 없습니다: ${m[1]}`);
    if (fx.type === 'ofx') {
      if (!(m[2] in (fx.defaults || {}))) fail(`플러그인 '${fx.label}'에는 '${m[2]}' 파라미터가 없습니다. 사용 가능: ${Object.keys(fx.defaults || {}).join(', ')}`);
      return;
    }
    if (!(m[2] in EFFECTS[fx.type].params)) fail(`${fx.type}에는 '${m[2]}' 파라미터가 없습니다`);
    return;
  }
  fail(`키프레임 가능한 속성: ${Object.keys(TRANSFORM_PROPS).join(', ')}, volume, reveal(텍스트), fx.<effectId>.<param>`);
}

function addEffect(p, { clipId, type, params = {}, ofx }) {
  const c = getClip(p, clipId);
  if (type === 'ofx') {
    // `ofx` (plugin descriptor from the catalog) is filled in by the main process before this runs
    if (!ofx) fail('OpenFX 플러그인 정보가 없습니다 (plugin 인자로 플러그인 ID를 지정하세요)');
    if (c.type !== 'media') fail('OpenFX 플러그인은 비디오/이미지 클립에만 적용할 수 있습니다');
    const defaults = {};
    for (const pd of ofx.params) defaults[pd.name] = pd.default;
    const fx = { id: uid('fx'), type: 'ofx', plugin: ofx.id, label: ofx.label, enabled: true, defaults, params: {} };
    for (const [k, v] of Object.entries(params)) {
      if (!(k in defaults)) fail(`플러그인 '${ofx.label}'에는 '${k}' 파라미터가 없습니다. 사용 가능: ${Object.keys(defaults).join(', ')}`);
      fx.params[k] = v;
    }
    c.effects.push(fx);
    return fx;
  }
  const def = EFFECTS[type];
  if (!def) fail(`알 수 없는 이펙트: ${type}. 사용 가능: ${Object.keys(EFFECTS).join(', ')}`);
  const fx = { id: uid('fx'), type, enabled: true, params: {} };
  for (const [k, d] of Object.entries(def.params)) fx.params[k] = params[k] !== undefined ? params[k] : d.def;
  c.effects.push(fx);
  return fx;
}

function updateEffect(p, { clipId, effectId, params, enabled }) {
  const c = getClip(p, clipId);
  const fx = c.effects.find((e) => e.id === effectId);
  if (!fx) fail(`이펙트를 찾을 수 없습니다: ${effectId}`);
  if (params && fx.type === 'ofx') {
    for (const k of Object.keys(params)) if (!(k in (fx.defaults || {}))) fail(`플러그인 '${fx.label}'에는 '${k}' 파라미터가 없습니다. 사용 가능: ${Object.keys(fx.defaults || {}).join(', ')}`);
  }
  if (params) Object.assign(fx.params, params);
  if (enabled !== undefined) fx.enabled = !!enabled;
  return fx;
}

function removeEffect(p, { clipId, effectId }) {
  const c = getClip(p, clipId);
  c.effects = c.effects.filter((e) => e.id !== effectId);
  for (const k of Object.keys(c.keyframes)) if (k.startsWith(`fx.${effectId}.`)) delete c.keyframes[k];
  return { ok: true };
}

function applyPreset(p, { clipId, preset }) {
  const c = getClip(p, clipId);
  if (!PRESETS[preset]) fail(`알 수 없는 프리셋: ${preset}. 사용 가능: ${Object.keys(PRESETS).join(', ')}`);
  const d = c.duration;
  const tr = c.transform;
  const k = (prop, list) => setKeyframes(p, { clipId, property: prop, keyframes: list });
  const W = p.settings.width, H = p.settings.height;
  switch (preset) {
    case 'fadeIn':
      c.transitionIn = { type: 'fade', duration: Math.min(0.5, d / 2) };
      break;
    case 'fadeOut':
      c.transitionOut = { type: 'fade', duration: Math.min(0.5, d / 2) };
      break;
    case 'fadeInOut':
      c.transitionIn = { type: 'fade', duration: Math.min(0.5, d / 3) };
      c.transitionOut = { type: 'fade', duration: Math.min(0.5, d / 3) };
      break;
    case 'zoomIn':
      k('scale', [{ time: 0, value: tr.scale }, { time: d, value: tr.scale * 1.15, ease: 'linear' }]);
      break;
    case 'zoomOut':
      k('scale', [{ time: 0, value: tr.scale * 1.15 }, { time: d, value: tr.scale }]);
      break;
    case 'kenBurns':
      k('scale', [{ time: 0, value: tr.scale * 1.05 }, { time: d, value: tr.scale * 1.2 }]);
      k('x', [{ time: 0, value: tr.x - W * 0.03 }, { time: d, value: tr.x + W * 0.03 }]);
      break;
    case 'slideInLeft':
      k('x', [{ time: 0, value: tr.x - W, ease: 'easeOut' }, { time: Math.min(0.6, d), value: tr.x }]);
      break;
    case 'slideInRight':
      k('x', [{ time: 0, value: tr.x + W, ease: 'easeOut' }, { time: Math.min(0.6, d), value: tr.x }]);
      break;
    case 'slideInUp':
      k('y', [{ time: 0, value: tr.y + H * 0.3, ease: 'easeOut' }, { time: Math.min(0.6, d), value: tr.y }]);
      k('opacity', [{ time: 0, value: 0, ease: 'easeOut' }, { time: Math.min(0.6, d), value: tr.opacity }]);
      break;
    case 'popIn':
      k('scale', [{ time: 0, value: 0, ease: 'backOut' }, { time: Math.min(0.45, d), value: tr.scale }]);
      break;
    case 'spinIn':
      k('rotation', [{ time: 0, value: tr.rotation - 180, ease: 'easeOut' }, { time: Math.min(0.7, d), value: tr.rotation }]);
      k('scale', [{ time: 0, value: 0, ease: 'easeOut' }, { time: Math.min(0.7, d), value: tr.scale }]);
      break;
    case 'shake': {
      const list = [];
      const steps = Math.max(2, Math.floor(Math.min(d, 1) * 20));
      for (let i = 0; i <= steps; i++) list.push({ time: (i / steps) * Math.min(d, 1), value: tr.x + (i === steps ? 0 : (i % 2 ? 1 : -1) * 18) });
      k('x', list);
      break;
    }
    case 'typewriter':
      if (c.type !== 'text') fail('타자기 프리셋은 텍스트 클립에만 적용됩니다');
      k('reveal', [{ time: 0, value: 0 }, { time: Math.min(d * 0.7, Math.max(0.5, c.text.content.length * 0.06)), value: 100 }]);
      break;
  }
  return c;
}

function detachAudio(p, { clipId }) {
  const c = getClip(p, clipId);
  const m = c.mediaId && getMedia(p, c.mediaId);
  if (!m || m.type !== 'video' || !m.hasAudio) fail('오디오가 있는 비디오 클립만 분리할 수 있습니다');
  const trackId = findFreeTrack(p, 'audio', c.start, c.duration);
  const a = baseClip(p, { type: 'media', name: m.name + ' (오디오)', trackId, start: c.start, duration: c.duration, in: c.in, extra: { mediaId: m.id } });
  a.speed = c.speed;
  a.volume = c.volume;
  if (c.keyframes.volume) a.keyframes.volume = c.keyframes.volume;
  c.muted = true;
  p.clips.push(a);
  return a;
}

function duplicateClip(p, { clipId, start, trackId }) {
  const c = getClip(p, clipId);
  const d = JSON.parse(JSON.stringify(c));
  d.id = uid('clip');
  d.start = start !== undefined ? num(start, 'start', { min: 0 }) : c.start + c.duration;
  d.trackId = trackId || (overlaps(p, c.trackId, d.start, d.duration) ? findFreeTrack(p, getTrack(p, c.trackId).kind, d.start, d.duration) : c.trackId);
  for (const fx of d.effects) {
    const nid = uid('fx');
    for (const k of Object.keys(d.keyframes)) if (k.startsWith(`fx.${fx.id}.`)) {
      d.keyframes[k.replace(fx.id, nid)] = d.keyframes[k];
      delete d.keyframes[k];
    }
    fx.id = nid;
  }
  p.clips.push(d);
  return d;
}

/** Summarised, LLM-friendly view of the project. */
function describe(p) {
  return {
    name: p.name,
    settings: p.settings,
    duration: +projectDuration(p).toFixed(3),
    media: p.media.map((m) => ({ id: m.id, name: m.name, type: m.type, duration: m.duration, width: m.width, height: m.height, hasAudio: m.hasAudio, path: m.path })),
    tracks: p.tracks.map((t) => ({
      ...t,
      clips: p.clips
        .filter((c) => c.trackId === t.id)
        .sort((a, b) => a.start - b.start)
        .map((c) => ({
          id: c.id,
          type: c.type,
          name: c.name,
          mediaId: c.mediaId,
          start: +c.start.toFixed(3),
          end: +(c.start + c.duration).toFixed(3),
          duration: +c.duration.toFixed(3),
          in: +c.in.toFixed(3),
          speed: c.speed,
          volume: c.volume,
          muted: c.muted || undefined,
          transform: c.transform,
          blendMode: c.blendMode !== 'normal' ? c.blendMode : undefined,
          text: c.text,
          shape: c.shape,
          effects: c.effects.length ? c.effects : undefined,
          keyframes: Object.keys(c.keyframes).length ? c.keyframes : undefined,
          transitionIn: c.transitionIn.type !== 'none' ? c.transitionIn : undefined,
          transitionOut: c.transitionOut.type !== 'none' ? c.transitionOut : undefined,
        })),
    })),
    markers: p.markers,
  };
}

/** Commands that mutate the project. name -> fn(project, args) */
const MUTATIONS = {
  setSettings: (p, a) => {
    if (a.name) p.name = String(a.name);
    const s = p.settings;
    if (a.width) s.width = Math.round(num(a.width, 'width', { min: 16, max: 7680 }));
    if (a.height) s.height = Math.round(num(a.height, 'height', { min: 16, max: 4320 }));
    if (a.fps) s.fps = num(a.fps, 'fps', { min: 1, max: 120 });
    if (a.background) s.background = a.background;
    return s;
  },
  addTrack: (p, a) => addTrack(p, a),
  updateTrack: (p, { trackId, ...patch }) => {
    const t = getTrack(p, trackId);
    for (const k of ['name', 'hidden', 'muted', 'locked']) if (patch[k] !== undefined) t[k] = k === 'name' ? String(patch[k]) : !!patch[k];
    return t;
  },
  removeTrack: (p, { trackId }) => {
    getTrack(p, trackId);
    p.tracks = p.tracks.filter((t) => t.id !== trackId);
    p.clips = p.clips.filter((c) => c.trackId !== trackId);
    return { ok: true };
  },
  removeMedia: (p, { mediaId }) => {
    getMedia(p, mediaId);
    p.media = p.media.filter((m) => m.id !== mediaId);
    p.clips = p.clips.filter((c) => c.mediaId !== mediaId);
    return { ok: true };
  },
  addClip,
  addText,
  addShape,
  updateClip: (p, { clipId, patch, ...rest }) => {
    const c = getClip(p, clipId);
    const pt = patch || rest;
    const newTrack = pt.trackId || c.trackId;
    const newStart = pt.start !== undefined ? Number(pt.start) : c.start;
    const newDur = pt.duration !== undefined ? Number(pt.duration) : c.duration;
    if ((pt.trackId || pt.start !== undefined || pt.duration !== undefined) && overlaps(p, newTrack, newStart, newDur, [c.id])) {
      if (pt.overwrite) clearRange(p, newTrack, newStart, newStart + newDur);
      else if (!pt.allowOverlap) fail('해당 위치에 다른 클립이 겹칩니다 (overwrite: true 로 덮어쓰기 가능)');
    }
    applyClipPatch(p, c, pt);
    return c;
  },
  updateClips: (p, { updates }) => {
    if (!Array.isArray(updates)) fail('updates 배열이 필요합니다');
    return updates.map((u) => MUTATIONS.updateClip(p, { ...u, patch: { allowOverlap: true, ...(u.patch || {}) } }).id);
  },
  splitClip: (p, a) => splitClip(p, a).map((c) => c.id),
  splitAt: (p, { time, trackIds }) => {
    const ids = [];
    for (const c of p.clips.slice()) {
      if (trackIds && !trackIds.includes(c.trackId)) continue;
      if (time > c.start + EPS && time < c.start + c.duration - EPS) ids.push(splitClip(p, { clipId: c.id, time })[1].id);
    }
    return { newClipIds: ids };
  },
  deleteClips,
  removeRange,
  removeRanges,
  duplicateClip,
  detachAudio,
  setKeyframe,
  setKeyframes,
  removeKeyframe,
  addEffect,
  updateEffect,
  removeEffect,
  applyPreset,
  addMarker: (p, { time, label = '' }) => {
    const m = { id: uid('mk'), time: num(time, 'time', { min: 0 }), label: String(label) };
    p.markers.push(m);
    return m;
  },
  removeMarker: (p, { markerId }) => {
    p.markers = p.markers.filter((m) => m.id !== markerId);
    return { ok: true };
  },
  addMediaRecord: (p, { media }) => {
    p.media.push(media);
    return media;
  },
  replaceProject: (p, { project }) => project,
};

module.exports = { createProject, describe, projectDuration, MUTATIONS, CommandError, uid, getMedia, getClip };
