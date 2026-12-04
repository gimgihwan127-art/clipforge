// Timeline panel: tracks, clips, ruler, playhead, drag / trim / razor / drop.
import { S, emit, on, cmd, toast, getClip, getMedia, select, setTime, projectDuration, addEffectUI } from './store.js';

const $ = (s) => document.querySelector(s);
const HEADER_H = 26;
let drag = null;

function orderedTracks() {
  const v = S.project.tracks.filter((t) => t.kind === 'video').slice().reverse();
  const a = S.project.tracks.filter((t) => t.kind === 'audio');
  return [...v, ...a];
}

function clipClass(c) {
  if (c.type !== 'media') return c.type;
  const m = getMedia(c.mediaId);
  const tr = S.project.tracks.find((t) => t.id === c.trackId);
  if (tr && tr.kind === 'audio') return 'audio';
  return m && m.type === 'image' ? 'image' : m && m.type === 'audio' ? 'audio' : m && m.type === 'lottie' ? 'lottie' : 'video';
}

function niceStep(pps) {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  return steps.find((s) => s * pps >= 70) || 600;
}

function fmtRuler(t) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${(s < 10 ? '0' : '') + (Number.isInteger(s) ? s : s.toFixed(1))}`;
}

export function renderTimeline() {
  if (!S.project) return;
  const pps = S.pxPerSec;
  const scroll = $('#tlScroll');
  const dur = projectDuration();
  const width = Math.max(scroll.clientWidth, (dur + 30) * pps);
  $('#tlInner').style.width = width + 'px';

  // ruler
  const ruler = $('#ruler');
  const step = niceStep(pps);
  const minor = step / 5;
  let html = '';
  const maxT = width / pps;
  for (let t = 0; t <= maxT; t += minor) {
    const isMajor = Math.abs(t / step - Math.round(t / step)) < 1e-6;
    const x = t * pps;
    html += `<div class="tick ${isMajor ? 'major' : 'minor'}" style="left:${x}px"></div>`;
    if (isMajor) html += `<div class="lbl" style="left:${x}px">${fmtRuler(Math.round(t * 100) / 100)}</div>`;
  }
  const MC = { green: '#4caf50', red: '#e5484d', purple: '#a06cd5', orange: '#f5a524', yellow: '#f4c542', white: '#eeeeee', blue: '#3a8bff', cyan: '#2ec5d3' };
  const pin = S.project.inPoint, pout = S.project.outPoint;
  if (pin != null || pout != null) {
    const a = (pin ?? 0) * pps, b = (pout ?? dur) * pps;
    html += `<div class="io-range" title="인/아웃 구간 (I/O, Alt+X 지우기)" style="left:${a}px;width:${Math.max(0, b - a)}px"></div>`;
  }
  for (const m of S.project.markers || []) {
    const tip = escapeHtml((m.label || '마커') + (m.comment ? '\n' + m.comment : ''));
    html += `<div class="marker" data-marker="${m.id}" title="${tip}" style="left:${m.time * pps}px;background:${MC[m.color] || MC.yellow}"></div>`;
  }
  ruler.innerHTML = html;

  // headers + lanes
  const tracks = orderedTracks();
  const headers = $('#trackHeaders');
  headers.innerHTML = tracks
    .map((t) => {
      const vis = t.kind === 'video'
        ? `<button data-tk="hidden" class="${t.hidden ? 'off' : 'on'}" title="트랙 출력 켜기/끄기">👁</button>`
        : '';
      return `<div class="track-header ${t.kind}" data-track="${t.id}">
        <span class="tname">${escapeHtml(t.name)}</span>${vis}
        <button data-tk="muted" class="${t.muted ? 'off' : 'on'}" title="음소거">${t.muted ? '🔇' : '🔊'}</button>
        <button data-tk="locked" class="${t.locked ? 'on' : ''}" title="잠금">${t.locked ? '🔒' : '🔓'}</button>
        <button data-tk="remove" title="트랙 삭제">✕</button>
      </div>`;
    })
    .join('');

  const lanes = $('#lanes');
  lanes.innerHTML = '';
  for (const t of tracks) {
    const lane = document.createElement('div');
    lane.className = `lane ${t.kind}`;
    lane.dataset.track = t.id;
    for (const c of S.project.clips.filter((c) => c.trackId === t.id)) lane.appendChild(clipEl(c, t));
    lanes.appendChild(lane);
  }
  updatePlayhead();
}

function clipEl(c, track) {
  const pps = S.pxPerSec;
  const el = document.createElement('div');
  const kind = clipClass(c);
  el.className = `clip ${kind} ${S.selection.has(c.id) ? 'selected' : ''} ${track.locked ? 'locked' : ''} ${c.disabled ? 'disabled' : ''}`;
  el.dataset.clip = c.id;
  el.style.left = c.start * pps + 'px';
  el.style.width = Math.max(2, c.duration * pps) + 'px';
  const m = c.mediaId ? getMedia(c.mediaId) : null;
  let inner = '';
  if (m && m.thumb && kind !== 'audio') inner += `<div class="thumbs" style="background-image:url('${S.pool.cacheUrl(m.thumb)}')"></div>`;
  if (m && m.waveform && (kind === 'audio' || (kind === 'video' && !c.muted))) {
    const full = (m.duration / (c.speed || 1)) * pps;
    const off = (c.in / (c.speed || 1)) * pps;
    const style = kind === 'audio' ? '' : 'top:60%;opacity:.55;';
    inner += `<div class="wave" style="${style}background-image:url('${S.pool.cacheUrl(m.waveform)}');background-size:${full}px 100%;background-position:${-off}px 0"></div>`;
  }
  if (c.transitionIn && c.transitionIn.type !== 'none') inner += `<div class="tr in" style="left:0;width:${c.transitionIn.duration * pps}px"></div>`;
  if (c.transitionOut && c.transitionOut.type !== 'none') inner += `<div class="tr out" style="right:0;width:${c.transitionOut.duration * pps}px"></div>`;
  const label = c.type === 'text' ? 'T  ' + c.text.content.split('\n')[0] : c.name;
  const speed = (c.speed && c.speed !== 1 ? ` [${Math.round(c.speed * 100)}%]` : '') + (c.keyframes && c.keyframes.timeRemap && c.keyframes.timeRemap.length ? ' ⏱' : '') +
    (c.masks && c.masks.length ? ' ◯' : '') + (c.matte && c.matte !== 'none' ? ' ▦' : '') + (c.parentId ? ' 🔗' : '');
  inner += `<div class="cl-name">${escapeHtml(label)}${speed}${c.muted && kind === 'video' ? ' 🔇' : ''}</div>`;
  if (c.effects && c.effects.length) inner += `<div class="fxdot">fx ${c.effects.length}</div>`;
  if (S.selection.has(c.id)) {
    const times = new Set();
    for (const kfs of Object.values(c.keyframes || {})) for (const k of kfs) times.add(k.t.toFixed(3));
    for (const t of times) inner += `<div class="kf" style="left:${+t * pps}px"></div>`;
  }
  inner += '<div class="handle l"></div><div class="handle r"></div>';
  el.innerHTML = inner;
  return el;
}

export function updatePlayhead() {
  const x = S.time * S.pxPerSec;
  $('#playhead').style.left = x + 'px';
  if (S.playing) {
    const sc = $('#tlScroll');
    if (x > sc.scrollLeft + sc.clientWidth - 60 || x < sc.scrollLeft) sc.scrollLeft = x - 60;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// ------------------------------------------------------------------ interactions
function timeAtClientX(clientX) {
  const inner = $('#tlInner').getBoundingClientRect();
  return Math.max(0, (clientX - inner.left) / S.pxPerSec);
}

function laneAt(clientY) {
  for (const lane of document.querySelectorAll('.lane')) {
    const r = lane.getBoundingClientRect();
    if (clientY >= r.top && clientY < r.bottom) return lane.dataset.track;
  }
  return null;
}

function snapPoints(excludeIds) {
  const pts = [0, S.time];
  for (const c of S.project.clips) {
    if (excludeIds.has(c.id)) continue;
    pts.push(c.start, c.start + c.duration);
  }
  for (const m of S.project.markers || []) pts.push(m.time);
  return pts;
}

function snapTime(t, pts) {
  if (!S.snap) return { t, snapped: null };
  const thr = 8 / S.pxPerSec;
  let best = null;
  for (const p of pts) if (Math.abs(p - t) < thr && (best === null || Math.abs(p - t) < Math.abs(best - t))) best = p;
  return best === null ? { t, snapped: null } : { t: best, snapped: best };
}

function showSnap(t) {
  const l = $('#snapLine');
  if (t === null || t === undefined) l.style.display = 'none';
  else {
    l.style.display = 'block';
    l.style.left = t * S.pxPerSec + 'px';
  }
}

function startScrub(e) {
  const move = (ev) => {
    setTime(timeAtClientX(ev.clientX));
  };
  move(e);
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

function onLanesMouseDown(e) {
  if (e.button !== 0) return;
  const clipNode = e.target.closest('.clip');
  if (!clipNode) {
    if (!e.shiftKey) select([]);
    startScrub(e);
    return;
  }
  const clip = getClip(clipNode.dataset.clip);
  const track = S.project.tracks.find((t) => t.id === clip.trackId);
  if (track.locked) return;

  if (S.tool === 'razor') {
    let t = timeAtClientX(e.clientX);
    if (Math.abs(t - S.time) < 6 / S.pxPerSec) t = S.time;
    cmd('splitClip', { clipId: clip.id, time: t }).catch(() => {});
    return;
  }

  if (TRIM_TOOLS.has(S.tool)) return startTrimTool(e, clip, clipNode);

  const mode = e.target.classList.contains('handle') ? (e.target.classList.contains('l') ? 'trimL' : 'trimR') : 'move';
  if (!S.selection.has(clip.id)) select([clip.id], e.shiftKey);
  else if (e.shiftKey) {
    select([clip.id], true);
    return;
  }
  const ids = mode === 'move' ? [...S.selection] : [clip.id];
  const orig = new Map(ids.map((id) => {
    const c = getClip(id);
    return [id, { start: c.start, duration: c.duration, in: c.in, trackId: c.trackId }];
  }));
  drag = { mode, primary: clip.id, ids, orig, x0: e.clientX, moved: false, exclude: new Set(ids) };
  drag.pts = snapPoints(drag.exclude);
  window.addEventListener('mousemove', onDragMove);
  window.addEventListener('mouseup', onDragUp);
  e.preventDefault();
}

// ------------------------------------------------------------------ Premiere trim tools
const TRIM_TOOLS = new Set(['ripple', 'roll', 'slip', 'slide']);
const TOOL_NAMES = { ripple: '리플', roll: '롤', slip: '슬립', slide: '슬라이드' };

function startTrimTool(e, clip, node) {
  select([clip.id]);
  const r = node.getBoundingClientRect();
  const edge = e.clientX - r.left < r.width / 2 ? 'start' : 'end';
  let target = clip;
  if (S.tool === 'roll' && edge === 'start') {
    // roll the cut on the left: that edit belongs to the previous adjacent clip
    target = S.project.clips.find((c) => c.trackId === clip.trackId && c.id !== clip.id && Math.abs(c.start + c.duration - clip.start) < 1e-3);
    if (!target) return;
  }
  const tip = document.createElement('div');
  tip.className = 'trim-tip';
  document.body.appendChild(tip);
  const pts = snapPoints(new Set([clip.id]));
  const edgeT = edge === 'start' ? clip.start : clip.start + clip.duration;
  const x0 = e.clientX;
  let delta = 0;
  const move = (ev) => {
    delta = (ev.clientX - x0) / S.pxPerSec;
    let snapAt = null;
    if (S.tool === 'ripple' || S.tool === 'roll' || S.tool === 'slide') {
      const ref = S.tool === 'slide' ? clip.start : edgeT;
      const sn = snapTime(ref + delta, pts);
      if (sn.snapped !== null) { delta = sn.t - ref; snapAt = sn.snapped; }
    }
    showSnap(snapAt);
    const sign = delta >= 0 ? '+' : '';
    tip.textContent = `${TOOL_NAMES[S.tool]}${S.tool === 'ripple' ? (edge === 'start' ? ' (시작)' : ' (끝)') : ''} ${sign}${delta.toFixed(2)}초`;
    tip.style.left = ev.clientX + 12 + 'px';
    tip.style.top = ev.clientY - 24 + 'px';
  };
  const up = async () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    tip.remove();
    showSnap(null);
    if (Math.abs(delta) < 1e-3) return;
    const map = {
      ripple: ['rippleTrim', { clipId: clip.id, edge, delta, allTracks: e.altKey }],
      roll: ['rollEdit', { clipId: target.id, delta }],
      slip: ['slipClip', { clipId: clip.id, delta: -delta * (clip.speed || 1) }],
      slide: ['slideClip', { clipId: clip.id, delta }],
    };
    const [name, args] = map[S.tool];
    await cmd(name, args).catch(() => {});
  };
  move(e);
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
  e.preventDefault();
}

function neighbours(clip, trackId) {
  let left = 0, right = Infinity;
  for (const c of S.project.clips) {
    if (c.id === clip.id || c.trackId !== trackId) continue;
    if (c.start + c.duration <= clip.start + 1e-6) left = Math.max(left, c.start + c.duration);
    if (c.start >= clip.start + clip.duration - 1e-6) right = Math.min(right, c.start);
  }
  return { left, right };
}

function onDragMove(e) {
  if (!drag) return;
  const dx = e.clientX - drag.x0;
  if (!drag.moved && Math.abs(dx) < 3 && drag.mode !== 'move') return;
  if (!drag.moved && Math.abs(dx) < 3 && Math.abs(e.movementY) < 3 && !drag.trackMoved) {
    // allow small jitter
  }
  drag.moved = true;
  const dt = dx / S.pxPerSec;
  const p = getClip(drag.primary);
  const o = drag.orig.get(drag.primary);
  const media = p.mediaId ? getMedia(p.mediaId) : null;
  const speed = p.speed || 1;
  let snapAt = null;

  if (drag.mode === 'move') {
    let ns = Math.max(0, o.start + dt);
    const s1 = snapTime(ns, drag.pts);
    const s2 = snapTime(ns + o.duration, drag.pts);
    if (s1.snapped !== null) { ns = s1.t; snapAt = s1.snapped; }
    else if (s2.snapped !== null) { ns = s2.t - o.duration; snapAt = s2.snapped; }
    let delta = ns - o.start;
    // never push any selected clip below 0
    for (const [, oo] of drag.orig) delta = Math.max(delta, -oo.start);
    // track change (same kind)
    const overTrack = laneAt(e.clientY);
    let trackShift = 0;
    if (overTrack) {
      const kindOf = (id) => S.project.tracks.find((t) => t.id === id).kind;
      const primKind = kindOf(o.trackId);
      if (kindOf(overTrack) === primKind) {
        const list = S.project.tracks.filter((t) => t.kind === primKind).map((t) => t.id);
        trackShift = list.indexOf(overTrack) - list.indexOf(o.trackId);
      }
    }
    for (const [id, oo] of drag.orig) {
      const c = getClip(id);
      c.start = oo.start + delta;
      const kind = S.project.tracks.find((t) => t.id === oo.trackId).kind;
      const list = S.project.tracks.filter((t) => t.kind === kind).map((t) => t.id);
      const ni = list.indexOf(oo.trackId) + trackShift;
      c.trackId = ni >= 0 && ni < list.length ? list[ni] : oo.trackId;
    }
  } else if (drag.mode === 'trimL') {
    const nb = neighbours({ ...p, start: o.start, duration: o.duration }, p.trackId);
    let ns = o.start + dt;
    const sn = snapTime(ns, drag.pts);
    if (sn.snapped !== null) { ns = sn.t; snapAt = sn.snapped; }
    const minStart = Math.max(nb.left, media && media.type !== 'image' ? o.start - o.in / speed : 0, 0);
    ns = Math.min(Math.max(ns, minStart), o.start + o.duration - 1 / S.project.settings.fps);
    p.start = ns;
    p.duration = o.start + o.duration - ns;
    p.in = media && media.type !== 'image' ? o.in + (ns - o.start) * speed : o.in;
  } else if (drag.mode === 'trimR') {
    const nb = neighbours({ ...p, start: o.start, duration: o.duration }, p.trackId);
    let ne = o.start + o.duration + dt;
    const sn = snapTime(ne, drag.pts);
    if (sn.snapped !== null) { ne = sn.t; snapAt = sn.snapped; }
    const maxEnd = Math.min(nb.right, media && media.type !== 'image' ? o.start + (media.duration - o.in) / speed : Infinity);
    ne = Math.max(Math.min(ne, maxEnd), o.start + 1 / S.project.settings.fps);
    p.duration = ne - o.start;
  }
  showSnap(snapAt);
  renderTimeline();
  emit('preview-dirty');
}

async function onDragUp() {
  window.removeEventListener('mousemove', onDragMove);
  window.removeEventListener('mouseup', onDragUp);
  showSnap(null);
  const d = drag;
  drag = null;
  if (!d || !d.moved) return;
  try {
    if (d.mode === 'move') {
      if (d.ids.length === 1) {
        const c = getClip(d.ids[0]);
        await cmd('updateClip', { clipId: c.id, patch: { start: c.start, trackId: c.trackId, overwrite: true } });
      } else {
        await cmd('updateClips', { updates: d.ids.map((id) => ({ clipId: id, patch: { start: getClip(id).start, trackId: getClip(id).trackId } })) });
      }
    } else {
      const c = getClip(d.primary);
      const o = d.orig.get(d.primary);
      const patch = { start: c.start, in: c.in, duration: c.duration, allowOverlap: true };
      if (d.mode === 'trimL') patch.shiftKeyframes = o.start - c.start;
      await cmd('updateClip', { clipId: c.id, patch });
    }
  } catch (_) {
    emit('resync');
  }
}

// ------------------------------------------------------------------ drop targets
async function onDrop(e) {
  e.preventDefault();
  document.querySelectorAll('.lane.drop').forEach((l) => l.classList.remove('drop'));
  const dt = e.dataTransfer;
  const trackId = laneAt(e.clientY);
  let time = timeAtClientX(e.clientX);
  const sn = snapTime(time, snapPoints(new Set()));
  time = sn.t;
  const clipNode = e.target.closest && e.target.closest('.clip');

  const fxType = dt.getData('application/x-cf-effect');
  const preset = dt.getData('application/x-cf-preset');
  if ((fxType || preset) && clipNode) {
    const clipId = clipNode.dataset.clip;
    if (fxType) await addEffectUI(clipId, fxType).catch(() => {});
    else await cmd('applyPreset', { clipId, preset }).catch(() => {});
    select([clipId]);
    return;
  }
  let mediaIds = [];
  const mid = dt.getData('application/x-cf-media');
  if (mid) mediaIds = [mid];
  else if (dt.files && dt.files.length) {
    const paths = [...dt.files].map((f) => window.cf.pathForFile(f)).filter(Boolean);
    const res = await cmd('importMedia', { paths });
    for (const r of res) if (r.error) toast(`${r.path}: ${r.error}`, 'err');
    mediaIds = res.filter((r) => r.id).map((r) => r.id);
  }
  for (const id of mediaIds) {
    const m = getMedia(id);
    const tr = trackId && S.project.tracks.find((t) => t.id === trackId);
    let target = trackId;
    if (tr && m.type === 'audio' && tr.kind !== 'audio') target = undefined;
    if (tr && (m.type === 'image' || m.type === 'lottie') && tr.kind !== 'video') target = undefined;
    const clip = await cmd('addClip', { mediaId: id, trackId: target, start: time }).catch(() => null);
    if (clip) {
      time = clip.start + clip.duration;
      select([clip.id]);
    }
  }
}

export function initTimeline() {
  const lanes = $('#lanes');
  lanes.addEventListener('mousedown', onLanesMouseDown);
  $('#ruler').addEventListener('mousedown', (e) => startScrub(e));
  lanes.addEventListener('dblclick', (e) => {
    const c = e.target.closest('.clip');
    if (c) {
      const clip = getClip(c.dataset.clip);
      setTime(Math.min(Math.max(S.time, clip.start), clip.start + clip.duration - 0.001));
    }
  });
  lanes.addEventListener('dragover', (e) => {
    e.preventDefault();
    const tid = laneAt(e.clientY);
    document.querySelectorAll('.lane').forEach((l) => l.classList.toggle('drop', l.dataset.track === tid));
  });
  lanes.addEventListener('dragleave', (e) => {
    if (!lanes.contains(e.relatedTarget)) document.querySelectorAll('.lane.drop').forEach((l) => l.classList.remove('drop'));
  });
  lanes.addEventListener('drop', onDrop);

  // razor hover line
  lanes.addEventListener('mousemove', (e) => {
    let line = document.querySelector('.razor-line');
    if (S.tool !== 'razor' || !e.target.closest('.clip')) {
      if (line) line.remove();
      return;
    }
    if (!line) {
      line = document.createElement('div');
      line.className = 'razor-line';
      $('#tlInner').appendChild(line);
    }
    line.style.left = timeAtClientX(e.clientX) * S.pxPerSec + 'px';
  });

  $('#trackHeaders').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const trackId = b.closest('.track-header').dataset.track;
    const t = S.project.tracks.find((t) => t.id === trackId);
    const k = b.dataset.tk;
    if (k === 'remove') {
      const n = S.project.clips.filter((c) => c.trackId === trackId).length;
      if (n && !confirm(`${t.name} 트랙과 클립 ${n}개를 삭제할까요?`)) return;
      cmd('removeTrack', { trackId }).catch(() => {});
    } else cmd('updateTrack', { trackId, [k]: !t[k] }).catch(() => {});
  });

  // keep header scroll in sync with lanes
  const sc = $('#tlScroll');
  sc.addEventListener('scroll', () => {
    $('#trackHeaders').style.transform = `translateY(${-sc.scrollTop}px)`;
  });
  sc.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const tAt = timeAtClientX(e.clientX);
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoom(S.pxPerSec * factor);
      const inner = $('#tlInner').getBoundingClientRect();
      sc.scrollLeft += tAt * S.pxPerSec - (e.clientX - inner.left);
    } else if (e.altKey) {
      e.preventDefault();
      sc.scrollLeft += e.deltaY;
    }
  }, { passive: false });

  $('#zoom').addEventListener('input', (e) => setZoom(+e.target.value, false));
  on('time', updatePlayhead);
}

export function setZoom(pps, syncSlider = true) {
  S.pxPerSec = Math.max(2, Math.min(600, pps));
  if (syncSlider) $('#zoom').value = Math.min(400, S.pxPerSec);
  renderTimeline();
}

export function zoomToFit() {
  const d = projectDuration();
  if (d > 0) setZoom(($('#tlScroll').clientWidth - 40) / d);
}

export { HEADER_H };
