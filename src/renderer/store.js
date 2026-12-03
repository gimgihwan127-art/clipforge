// Renderer-side state. The main process is the source of truth; we keep a mirror + UI-only state.
export const S = {
  project: null,
  canUndo: false,
  canRedo: false,
  filePath: null,
  dirty: false,
  selection: new Set(),
  time: 0,
  playing: false,
  pxPerSec: 60,
  tool: 'select',
  snap: true,
  pool: null,
  apiBase: '',
  token: '',
};

const listeners = {};
export function on(evt, fn) {
  (listeners[evt] = listeners[evt] || []).push(fn);
}
export function emit(evt, data) {
  for (const fn of listeners[evt] || []) fn(data);
}

export function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'err' ? 6000 : 3000);
}

/** Send an editing command to the main process. */
export async function cmd(name, args = {}, { quiet = false } = {}) {
  const r = await window.cf.cmd(name, args);
  if (!r.ok) {
    if (!quiet) toast(r.error, 'err');
    throw new Error(r.error);
  }
  return r.result;
}

export function projectDuration() {
  return S.project ? S.project.clips.reduce((d, c) => Math.max(d, c.start + c.duration), 0) : 0;
}

export function getClip(id) {
  return S.project && S.project.clips.find((c) => c.id === id);
}
export function getMedia(id) {
  return S.project && S.project.media.find((m) => m.id === id);
}
export function trackOf(clip) {
  return S.project.tracks.find((t) => t.id === clip.trackId);
}
export function selectedClip() {
  if (S.selection.size !== 1) return null;
  return getClip([...S.selection][0]);
}
export function setTime(t) {
  const fps = S.project ? S.project.settings.fps : 30;
  t = Math.max(0, Math.round(t * fps) / fps);
  S.time = t;
  emit('time', t);
}
export function select(ids, additive = false) {
  if (!additive) S.selection.clear();
  for (const id of ids) {
    if (additive && S.selection.has(id)) S.selection.delete(id);
    else S.selection.add(id);
  }
  emit('selection');
}
