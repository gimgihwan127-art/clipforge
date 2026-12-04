// Project model + pure editing commands. Every edit (UI or Claude via MCP) goes through here.
const { EFFECTS, PRESETS, TRANSFORM_PROPS, EXTRA_PROPS, BLEND_MODES, TRANSITIONS, TEXT_ANIMATORS, MATTES, sortKeys, propValue, checkExpression } = require('../shared/anim');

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
    inPoint: null,
    outPoint: null,
  };
}

const MARKER_COLORS = ['green', 'red', 'purple', 'orange', 'yellow', 'white', 'blue', 'cyan'];

function mediaMaxDur(clip, media) {
  if (!media || media.type === 'image' || !media.duration) return Infinity;
  if (clip.keyframes && clip.keyframes.timeRemap) return Infinity;
  return Math.max(0.01, (media.duration - clip.in) / (clip.speed || 1));
}
function frame(p) {
  return 1 / (p.settings.fps || 30);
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
  if (patch.text && clip.text) {
    const { animator, ...rest } = patch.text;
    Object.assign(clip.text, rest);
    void animator;
  }
  if (patch.shape && clip.shape) Object.assign(clip.shape, patch.shape);
  if (patch.muted !== undefined) clip.muted = !!patch.muted;
  if (patch.disabled !== undefined) clip.disabled = !!patch.disabled;
  if (patch.pan !== undefined) clip.pan = num(patch.pan, 'pan', { min: -100, max: 100 });
  if (patch.audio) {
    clip.audio = { bass: 0, treble: 0, ...(clip.audio || {}) };
    for (const k of ['bass', 'treble']) if (patch.audio[k] !== undefined) clip.audio[k] = num(patch.audio[k], k, { min: -24, max: 24 });
  }
  if (patch.matte !== undefined) {
    if (!MATTES.includes(patch.matte)) fail(`matte는 ${MATTES.join(', ')} 중 하나 (위 트랙의 레이어를 매트로 사용)`);
    clip.matte = patch.matte === 'none' ? undefined : patch.matte;
  }
  if (patch.parentId !== undefined) {
    if (!patch.parentId) delete clip.parentId;
    else {
      let q = getClip(p, patch.parentId);
      if (q.id === clip.id) fail('자기 자신을 부모로 지정할 수 없습니다');
      for (let n = 0; q && n < 50; n++) {
        if (q.parentId === clip.id) fail('부모 관계가 순환합니다');
        q = q.parentId ? p.clips.find((c) => c.id === q.parentId) : null;
      }
      clip.parentId = patch.parentId;
    }
  }
  if (patch.text && clip.text && patch.text.animator) {
    const an = { type: 'none', spread: 30, ...(clip.text.animator || {}), ...patch.text.animator };
    if (!(an.type in TEXT_ANIMATORS)) fail(`텍스트 애니메이터: ${Object.keys(TEXT_ANIMATORS).join(', ')}`);
    an.spread = num(an.spread, 'spread', { min: 0, max: 100 });
    if (an.progress !== undefined) an.progress = num(an.progress, 'progress', { min: 0, max: 100 });
    clip.text.animator = an;
  }
  if (patch.shiftKeyframes) shiftKeyframes(clip, Number(patch.shiftKeyframes) || 0);
  // Clamp source range for media
  if (media && media.type !== 'image' && media.duration && !(clip.keyframes && clip.keyframes.timeRemap)) {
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
  const KINDS = { rect: '사각형', ellipse: '원', polygon: '다각형', star: '별', solid: '단색 레이어' };
  const kind = KINDS[args.kind] ? args.kind : 'rect';
  const shape = {
    kind: kind === 'solid' ? 'rect' : kind,
    points: kind === 'star' ? 5 : 6,
    innerRatio: 45,
    fillType: 'solid',
    fill2: '#ffffff',
    gradientAngle: 90,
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
  if (kind === 'solid') {
    shape.width = p.settings.width;
    shape.height = p.settings.height;
  }
  const clip = baseClip(p, { type: 'shape', name: KINDS[kind], trackId, start, duration, extra: { shape } });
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
  for (const c of p.clips) if (c.parentId && clipIds.includes(c.parentId)) delete c.parentId;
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
  if (property in TRANSFORM_PROPS || property === 'volume' || property === 'pan') return;
  if ((property === 'reveal' || property === 'textAnim') && c.type === 'text') return;
  if (property === 'timeRemap') {
    if (c.type !== 'media') fail('시간 다시 매핑은 미디어 클립에만 쓸 수 있습니다');
    return;
  }
  const mk = /^mask\.([^.]+)\.(.+)$/.exec(property || '');
  if (mk) {
    const m = (c.masks || []).find((x) => x.id === mk[1]);
    if (!m) fail(`마스크를 찾을 수 없습니다: ${mk[1]}`);
    if (!MASK_NUMERIC.includes(mk[2])) fail(`마스크 키프레임 속성: ${MASK_NUMERIC.join(', ')}`);
    return;
  }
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
  fail(`키프레임 가능한 속성: ${Object.keys(TRANSFORM_PROPS).join(', ')}, ${Object.keys(EXTRA_PROPS).join(', ')}, fx.<effectId>.<param>, mask.<maskId>.<x|y|width|height|feather|opacity|expansion|rotation>`);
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
    case 'textCascade':
      if (c.type !== 'text') fail('글자별 등장 프리셋은 텍스트 클립에만 적용됩니다');
      c.text.animator = { type: c.text.animator && c.text.animator.type !== 'none' ? c.text.animator.type : 'slideUp', spread: 40 };
      k('textAnim', [{ time: 0, value: 0, ease: 'easeOut' }, { time: Math.min(d * 0.8, Math.max(0.6, c.text.content.length * 0.05)), value: 100 }]);
      break;
    case 'bounceIn':
      k('scale', [{ time: 0, value: 0, ease: 'bounceOut' }, { time: Math.min(0.8, d), value: tr.scale }]);
      break;
    case 'elasticIn':
      k('scale', [{ time: 0, value: 0, ease: 'elasticOut' }, { time: Math.min(1, d), value: tr.scale }]);
      break;
    case 'wiggle':
      setExpression(p, { clipId, property: 'x', expression: 'wiggle(3, 12)' });
      setExpression(p, { clipId, property: 'y', expression: 'wiggle(3, 12)' });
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

// ---------------------------------------------------------------- layers without media
function addSpecialLayer(p, type, args) {
  const start = num(args.start ?? 0, 'start', { min: 0 });
  const duration = num(args.duration ?? (projectDuration(p) - start > 0.5 ? projectDuration(p) - start : 5), 'duration', { min: 0.01 });
  const trackId = args.trackId || findFreeTrack(p, 'video', start, duration);
  if (getTrack(p, trackId).kind !== 'video') fail('video 트랙에 놓아야 합니다');
  const clip = baseClip(p, { type, name: type === 'null' ? '널 오브젝트' : '조정 레이어', trackId, start, duration });
  p.clips.push(clip);
  applyClipPatch(p, clip, { transform: args.transform });
  return clip;
}

// ---------------------------------------------------------------- masks (After Effects style)
const MASK_NUMERIC = ['x', 'y', 'width', 'height', 'feather', 'opacity', 'expansion', 'rotation'];
function normMask(m, patch) {
  const out = { ...m };
  if (patch.shape !== undefined) {
    if (!['rect', 'ellipse', 'path'].includes(patch.shape)) fail("마스크 shape는 'rect', 'ellipse', 'path'");
    out.shape = patch.shape;
  }
  for (const k of MASK_NUMERIC) if (patch[k] !== undefined) out[k] = num(patch[k], k);
  if (patch.points !== undefined) {
    if (!Array.isArray(patch.points) || patch.points.length < 3) fail('path 마스크는 점이 3개 이상 필요합니다 ([[x,y], ...], 레이어 중심 기준 px)');
    out.points = patch.points.map((pt) => [Number(pt[0]) || 0, Number(pt[1]) || 0]);
  }
  if (patch.invert !== undefined) out.invert = !!patch.invert;
  if (patch.mode !== undefined) {
    if (!['add', 'subtract', 'intersect'].includes(patch.mode)) fail("마스크 mode는 'add', 'subtract', 'intersect'");
    out.mode = patch.mode;
  }
  if (patch.name !== undefined) out.name = String(patch.name);
  out.feather = Math.max(0, out.feather);
  out.opacity = Math.max(0, Math.min(100, out.opacity));
  return out;
}
function addMask(p, { clipId, ...rest }) {
  const c = getClip(p, clipId);
  if (c.type === 'null' || c.type === 'adjustment') fail('이 레이어에는 마스크를 쓸 수 없습니다');
  c.masks = c.masks || [];
  const m = normMask(
    { id: uid('mask'), name: `마스크 ${c.masks.length + 1}`, shape: 'ellipse', x: 0, y: 0, width: 600, height: 400, rotation: 0, feather: 40, opacity: 100, expansion: 0, invert: false, mode: 'add' },
    rest
  );
  c.masks.push(m);
  return m;
}
function updateMask(p, { clipId, maskId, ...rest }) {
  const c = getClip(p, clipId);
  const i = (c.masks || []).findIndex((m) => m.id === maskId);
  if (i < 0) fail(`마스크를 찾을 수 없습니다: ${maskId}`);
  c.masks[i] = normMask(c.masks[i], rest);
  return c.masks[i];
}
function removeMask(p, { clipId, maskId }) {
  const c = getClip(p, clipId);
  c.masks = (c.masks || []).filter((m) => m.id !== maskId);
  for (const k of Object.keys(c.keyframes)) if (k.startsWith(`mask.${maskId}.`)) delete c.keyframes[k];
  if (!c.masks.length) delete c.masks;
  return { ok: true };
}

// ---------------------------------------------------------------- expressions
function setExpression(p, { clipId, property, expression }) {
  const c = getClip(p, clipId);
  validateProperty(c, property);
  if (!expression) {
    if (c.expressions) delete c.expressions[property];
    if (c.expressions && !Object.keys(c.expressions).length) delete c.expressions;
    return { property, expression: null };
  }
  try {
    checkExpression(String(expression));
  } catch (e) {
    fail(e.message);
  }
  c.expressions = { ...(c.expressions || {}), [property]: String(expression) };
  return { property, expression: c.expressions[property] };
}

// ---------------------------------------------------------------- Premiere trim tools
function sameTrackSorted(p, trackId) {
  return p.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
}
function adjacent(p, c) {
  const list = sameTrackSorted(p, c.trackId);
  const prev = list.filter((x) => x.id !== c.id && Math.abs(x.start + x.duration - c.start) < 1e-3).pop() || null;
  const next = list.find((x) => x.id !== c.id && Math.abs(x.start - (c.start + c.duration)) < 1e-3) || null;
  return { prev, next };
}
function mediaOfClip(p, c) {
  return c.mediaId ? p.media.find((m) => m.id === c.mediaId) : null;
}

/** Ripple trim: change one edge and move everything after it so no gap/overlap appears. */
function rippleTrim(p, { clipId, edge = 'end', delta, allTracks = false }) {
  const c = getClip(p, clipId);
  let d = num(delta, 'delta');
  const media = mediaOfClip(p, c);
  const oldEnd = c.start + c.duration;
  const fr = frame(p);
  let shift;
  if (edge === 'end') {
    const max = mediaMaxDur(c, media);
    const nd = Math.max(fr, Math.min(max, c.duration + d));
    shift = nd - c.duration;
    c.duration = nd;
  } else if (edge === 'start') {
    const speed = c.speed || 1;
    const hasSrc = media && media.type !== 'image' && !(c.keyframes && c.keyframes.timeRemap);
    if (hasSrc) d = Math.max(d, -c.in / speed);
    d = Math.min(d, c.duration - fr);
    if (hasSrc) c.in += d * speed;
    c.duration -= d;
    shiftKeyframes(c, -d);
    shift = -d;
  } else fail("edge는 'start' 또는 'end'");
  for (const o of p.clips) {
    if (o.id === c.id) continue;
    if (!allTracks && o.trackId !== c.trackId) continue;
    if (o.start >= oldEnd - 1e-6) o.start = Math.max(0, o.start + shift);
  }
  for (const m of p.markers) if (allTracks && m.time >= oldEnd) m.time += shift;
  return { clipId: c.id, start: c.start, duration: c.duration, shifted: shift };
}

/** Rolling edit: move the cut between this clip and the next adjacent clip; total length unchanged. */
function rollEdit(p, { clipId, delta }) {
  const c = getClip(p, clipId);
  const { next } = adjacent(p, c);
  if (!next) fail('바로 뒤에 붙어 있는 클립이 없습니다 (롤링 편집은 맞닿은 두 클립 사이의 편집점을 옮깁니다)');
  let d = num(delta, 'delta');
  const fr = frame(p);
  const mc = mediaOfClip(p, c), mn = mediaOfClip(p, next);
  d = Math.min(d, mediaMaxDur(c, mc) - c.duration, next.duration - fr);
  const nHasSrc = mn && mn.type !== 'image' && !(next.keyframes && next.keyframes.timeRemap);
  if (nHasSrc) d = Math.max(d, -next.in / (next.speed || 1));
  d = Math.max(d, -(c.duration - fr));
  c.duration += d;
  next.start += d;
  next.duration -= d;
  if (nHasSrc) next.in += d * (next.speed || 1);
  shiftKeyframes(next, -d);
  return { editPoint: c.start + c.duration, delta: d };
}

/** Slip: change which part of the source is shown without moving the clip. */
function slipClip(p, { clipId, delta }) {
  const c = getClip(p, clipId);
  const media = mediaOfClip(p, c);
  if (!media || media.type === 'image') fail('슬립은 비디오/오디오 클립에만 쓸 수 있습니다');
  const used = c.duration * (c.speed || 1);
  c.in = Math.max(0, Math.min(Math.max(0, media.duration - used), c.in + num(delta, 'delta')));
  return { in: c.in };
}

/** Slide: move the clip between its neighbours, trimming them so the sequence length stays the same. */
function slideClip(p, { clipId, delta }) {
  const c = getClip(p, clipId);
  const { prev, next } = adjacent(p, c);
  let d = num(delta, 'delta');
  const fr = frame(p);
  if (prev) {
    d = Math.max(d, -(prev.duration - fr));
    d = Math.min(d, mediaMaxDur(prev, mediaOfClip(p, prev)) - prev.duration);
  } else d = Math.max(d, -c.start);
  if (next) {
    d = Math.min(d, next.duration - fr);
    const mn = mediaOfClip(p, next);
    if (mn && mn.type !== 'image' && !(next.keyframes && next.keyframes.timeRemap)) d = Math.max(d, -next.in / (next.speed || 1));
  }
  c.start += d;
  if (prev) prev.duration += d;
  if (next) {
    const mn = mediaOfClip(p, next);
    next.start += d;
    next.duration -= d;
    if (mn && mn.type !== 'image' && !(next.keyframes && next.keyframes.timeRemap)) next.in += d * (next.speed || 1);
    shiftKeyframes(next, -d);
  }
  return { start: c.start, delta: d };
}

// ---------------------------------------------------------------- in/out, lift & extract
function setInOut(p, { in: inPt, out }) {
  if (inPt !== undefined) p.inPoint = inPt === null ? null : num(inPt, 'in', { min: 0 });
  if (out !== undefined) p.outPoint = out === null ? null : num(out, 'out', { min: 0 });
  if (p.inPoint !== null && p.outPoint !== null && p.inPoint !== undefined && p.outPoint !== undefined && p.outPoint <= p.inPoint) fail('아웃 점은 인 점보다 뒤여야 합니다');
  return { in: p.inPoint ?? null, out: p.outPoint ?? null };
}
function rangeArgs(p, a) {
  const start = a.start !== undefined ? num(a.start, 'start', { min: 0 }) : p.inPoint;
  const end = a.end !== undefined ? num(a.end, 'end', { min: 0 }) : p.outPoint;
  if (start === null || start === undefined || end === null || end === undefined) fail('범위가 필요합니다 (start/end 또는 인/아웃 점)');
  if (end <= start) fail('end는 start보다 커야 합니다');
  return { start, end };
}
/** Lift: remove the range but leave a gap. */
function liftRange(p, a) {
  const { start, end } = rangeArgs(p, a);
  const tracks = a.trackIds && a.trackIds.length ? a.trackIds : p.tracks.filter((t) => !t.locked).map((t) => t.id);
  for (const tid of tracks) clearRange(p, tid, start, end);
  return { lifted: end - start };
}
/** Extract: remove the range and close the gap (ripple). */
function extractRange(p, a) {
  const { start, end } = rangeArgs(p, a);
  const r = removeRange(p, { start, end, trackIds: a.trackIds });
  if (p.outPoint !== null && p.outPoint !== undefined) p.outPoint = start;
  return r;
}

// ---------------------------------------------------------------- time remapping
function freezeFrame(p, { clipId, time, duration }) {
  const c = getClip(p, clipId);
  const media = mediaOfClip(p, c);
  if (!media || !['video', 'lottie'].includes(media.type)) fail('프레임 고정은 비디오/Lottie 클립에만 쓸 수 있습니다');
  let target = c;
  const t = time !== undefined ? num(time, 'time') : c.start;
  if (t > c.start + 1e-3 && t < c.start + c.duration - 1e-3) target = splitClip(p, { clipId, time: t })[1];
  const src = target.keyframes.timeRemap ? propValue(target, 'timeRemap', 0) : target.in;
  let hold = target;
  if (duration !== undefined) {
    // Premiere "Insert Frame Hold Segment": insert a hold of `duration`, push the rest of the track later
    const d = num(duration, 'duration', { min: frame(p) });
    const at = target.start;
    for (const o of p.clips) if (o.trackId === target.trackId && o.start >= at - 1e-6) o.start += d;
    hold = JSON.parse(JSON.stringify(target));
    hold.id = uid('clip');
    hold.start = at;
    hold.duration = d;
    hold.transitionIn = { ...hold.transitionIn, type: 'none' };
    hold.transitionOut = { ...hold.transitionOut, type: 'none' };
    p.clips.push(hold);
  }
  hold.keyframes.timeRemap = [{ t: 0, v: src, ease: 'hold' }];
  hold.muted = true;
  hold.name = hold.name.replace(/ \(정지\)$/, '') + ' (정지)';
  return hold;
}
function reverseClip(p, { clipId }) {
  const c = getClip(p, clipId);
  const media = mediaOfClip(p, c);
  if (!media || !['video', 'lottie'].includes(media.type)) fail('역재생은 비디오/Lottie 클립에만 쓸 수 있습니다');
  if (c.keyframes.timeRemap) {
    const k = c.keyframes.timeRemap;
    const first = propValue(c, 'timeRemap', 0), last = propValue(c, 'timeRemap', c.duration);
    if (k.length === 2 && Math.abs(k[0].v - last) < 1e-3 && Math.abs(k[1].v - first) < 1e-3) {
      // already reversed -> back to normal
      c.in = Math.min(first, last);
      delete c.keyframes.timeRemap;
      c.name = c.name.replace(/ \(역재생\)$/, '');
      return c;
    }
  }
  const a = c.in, b = Math.min(media.duration - 1 / 60, c.in + c.duration * (c.speed || 1));
  c.keyframes.timeRemap = [{ t: 0, v: b, ease: 'linear' }, { t: c.duration, v: a, ease: 'linear' }];
  c.muted = true;
  c.name = c.name.replace(/ \(역재생\)$/, '') + ' (역재생)';
  return c;
}
function clearTimeRemap(p, { clipId }) {
  const c = getClip(p, clipId);
  if (c.keyframes.timeRemap) {
    c.in = Math.max(0, propValue(c, 'timeRemap', 0));
    delete c.keyframes.timeRemap;
  }
  c.name = c.name.replace(/ \((정지|역재생)\)$/, '');
  applyClipPatch(p, c, {});
  return c;
}

// ---------------------------------------------------------------- clipboard
function renewIds(c) {
  c.id = uid('clip');
  for (const fx of c.effects || []) {
    const nid = uid('fx');
    for (const k of Object.keys(c.keyframes || {})) if (k.startsWith(`fx.${fx.id}.`)) {
      c.keyframes[`fx.${nid}.` + k.slice(`fx.${fx.id}.`.length)] = c.keyframes[k];
      delete c.keyframes[k];
    }
    if (c.expressions) for (const k of Object.keys(c.expressions)) if (k.startsWith(`fx.${fx.id}.`)) {
      c.expressions[`fx.${nid}.` + k.slice(`fx.${fx.id}.`.length)] = c.expressions[k];
      delete c.expressions[k];
    }
    fx.id = nid;
  }
  return c;
}
/** Paste copied clips at `time` keeping their relative timing and tracks. */
function pasteClips(p, { clips, time, overwrite = true }) {
  if (!Array.isArray(clips) || !clips.length) fail('붙여넣을 클립이 없습니다');
  const t0 = Math.min(...clips.map((c) => Number(c.start) || 0));
  const at = num(time, 'time', { min: 0 });
  const idMap = new Map();
  const out = [];
  for (const src of clips) {
    if (!src || (!src.type && !(src.id && p.clips.some((x) => x.id === src.id)))) continue;
    if (src.mediaId && !p.media.some((m) => m.id === src.mediaId)) fail('원본 미디어가 프로젝트에 없습니다');
    // prefer the live clip (full data) when it still exists; otherwise fill in any missing fields
    const live = src.id && p.clips.find((x) => x.id === src.id);
    let c;
    if (live) c = renewIds(JSON.parse(JSON.stringify({ ...live, trackId: src.trackId || live.trackId })));
    else {
      if (!['media', 'text', 'shape', 'null', 'adjustment'].includes(src.type)) fail(`알 수 없는 클립 종류: ${src.type}`);
      if (src.type === 'text' && !(src.text && typeof src.text.content === 'string')) fail('텍스트 클립에 text 정보가 없습니다');
      if (src.type === 'shape' && !(src.shape && src.shape.kind)) fail('도형 클립에 shape 정보가 없습니다');
      const def = baseClip(p, { type: src.type, trackId: src.trackId, start: 0, duration: num(src.duration, 'duration', { min: 0.01 }) });
      const copy = JSON.parse(JSON.stringify(src));
      delete copy.end;
      c = renewIds({ ...def, ...copy, transform: { ...def.transform, ...(copy.transform || {}) }, keyframes: copy.keyframes || {}, effects: copy.effects || [],
        transitionIn: { ...def.transitionIn, ...(copy.transitionIn || {}) }, transitionOut: { ...def.transitionOut, ...(copy.transitionOut || {}) } });
    }
    idMap.set(src.id, c.id);
    c.start = at + (src.start - t0);
    if (!p.tracks.some((t) => t.id === c.trackId)) c.trackId = findFreeTrack(p, src.mediaId && (p.media.find((m) => m.id === src.mediaId) || {}).type === 'audio' ? 'audio' : 'video', c.start, c.duration);
    if (overwrite) clearRange(p, c.trackId, c.start, c.start + c.duration);
    else if (overlaps(p, c.trackId, c.start, c.duration)) c.trackId = findFreeTrack(p, getTrack(p, c.trackId).kind, c.start, c.duration);
    p.clips.push(c);
    out.push(c);
  }
  for (const c of out) {
    if (c.parentId && idMap.has(c.parentId)) c.parentId = idMap.get(c.parentId);
    else if (c.parentId && !p.clips.some((x) => x.id === c.parentId)) delete c.parentId;
  }
  return out.map((c) => c.id);
}
/** Premiere "Paste Attributes" */
function copyAttributes(p, { fromClipId, toClipIds, what = ['effects', 'transform', 'keyframes'] }) {
  const src = getClip(p, fromClipId);
  if (!Array.isArray(toClipIds) || !toClipIds.length) fail('toClipIds가 필요합니다');
  const set = new Set(what);
  for (const id of toClipIds) {
    if (id === src.id) continue;
    const c = getClip(p, id);
    if (set.has('transform')) c.transform = { ...src.transform };
    if (set.has('blend')) c.blendMode = src.blendMode;
    if (set.has('effects')) {
      const fxs = JSON.parse(JSON.stringify(src.effects)).filter((fx) => fx.type !== 'ofx' || c.type === 'media');
      const tmp = renewIds({ effects: fxs, keyframes: Object.fromEntries(Object.entries(src.keyframes).filter(([k]) => k.startsWith('fx.'))) });
      c.effects.push(...tmp.effects);
      for (const [k, v] of Object.entries(tmp.keyframes)) c.keyframes[k] = JSON.parse(JSON.stringify(v));
    }
    if (set.has('keyframes')) {
      for (const [k, v] of Object.entries(src.keyframes)) if (!k.startsWith('fx.') && !k.startsWith('mask.') && k !== 'timeRemap') c.keyframes[k] = JSON.parse(JSON.stringify(v));
    }
    if (set.has('masks') && src.masks) c.masks = JSON.parse(JSON.stringify(src.masks)).map((m) => ({ ...m, id: uid('mask') }));
    if (set.has('expressions') && src.expressions) c.expressions = { ...(c.expressions || {}), ...Object.fromEntries(Object.entries(src.expressions).filter(([k]) => !k.startsWith('fx.') && !k.startsWith('mask.'))) };
    if (set.has('audio')) {
      c.volume = src.volume;
      if (src.pan !== undefined) c.pan = src.pan;
      if (src.audio) c.audio = { ...src.audio };
    }
    if (set.has('transitions')) {
      c.transitionIn = { ...src.transitionIn };
      c.transitionOut = { ...src.transitionOut };
    }
  }
  return { updated: toClipIds.length };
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
          disabled: c.disabled || undefined,
          pan: c.pan || undefined,
          audio: c.audio,
          matte: c.matte,
          parentId: c.parentId,
          masks: c.masks,
          expressions: c.expressions,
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
    inPoint: p.inPoint ?? null,
    outPoint: p.outPoint ?? null,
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
  addSubtitles: (p, { items, style = {}, transform, trackId }) => {
    if (!Array.isArray(items) || !items.length) fail('items 배열이 필요합니다');
    const tid = trackId || addTrack(p, { kind: 'video', name: '자막' }).id;
    const H = p.settings.height;
    const st = { size: Math.round(H * 0.045), weight: 600, strokeWidth: 3, ...style };
    const tf = { y: Math.round(H * 0.38), ...(transform || {}) };
    const ids = items.map((it) => addText(p, { text: it.text, start: it.start, duration: Math.max(0.05, it.end - it.start), trackId: tid, style: st, transform: tf, overwrite: true }).id);
    return { trackId: tid, clipIds: ids };
  },
  addNull: (p, a) => addSpecialLayer(p, 'null', a),
  addAdjustmentLayer: (p, a) => addSpecialLayer(p, 'adjustment', a),
  addMask,
  updateMask,
  removeMask,
  setExpression,
  rippleTrim,
  rollEdit,
  slipClip,
  slideClip,
  setInOut,
  liftRange,
  extractRange,
  freezeFrame,
  reverseClip,
  clearTimeRemap,
  pasteClips,
  copyAttributes,
  addMarker: (p, { time, label = '', color = 'green', comment = '', duration = 0 }) => {
    if (!MARKER_COLORS.includes(color)) fail(`마커 색: ${MARKER_COLORS.join(', ')}`);
    const m = { id: uid('mk'), time: num(time, 'time', { min: 0 }), label: String(label), color, comment: String(comment), duration: num(duration, 'duration', { min: 0 }) };
    p.markers.push(m);
    return m;
  },
  updateMarker: (p, { markerId, ...patch }) => {
    const m = p.markers.find((x) => x.id === markerId);
    if (!m) fail(`마커를 찾을 수 없습니다: ${markerId}`);
    if (patch.color !== undefined && !MARKER_COLORS.includes(patch.color)) fail(`마커 색: ${MARKER_COLORS.join(', ')}`);
    for (const k of ['label', 'comment', 'color']) if (patch[k] !== undefined) m[k] = String(patch[k]);
    if (patch.time !== undefined) m.time = num(patch.time, 'time', { min: 0 });
    if (patch.duration !== undefined) m.duration = num(patch.duration, 'duration', { min: 0 });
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
