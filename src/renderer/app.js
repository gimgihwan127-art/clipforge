// ClipForge renderer entry: preview engine, panels, dialogs, shortcuts and the bridge for Claude's requests.
import { S, on, emit, cmd, toast, getClip, getMedia, select, setTime, projectDuration, selectedClip, addEffectUI, loadPlugins } from './store.js';
import { MediaPool, drawFrame, visualClipsAt, mediaOf, sourceTime, renderStill, isRemapped } from './compositor.js';
import { initTimeline, renderTimeline, updatePlayhead, setZoom, zoomToFit } from './timeline.js';
import { renderInspector } from './inspector.js';
import { runExport } from './export.js';
import { hooks as pluginHooks, ofxPreview, ofxForget } from './plugins.js';

const A = window.CFAnim;
const cf = window.cf;
const $ = (s) => document.querySelector(s);

// ------------------------------------------------------------------ preview engine
const canvas = $('#preview');
const ctx = canvas.getContext('2d');
let needsDraw = true;
let previewScale = 0.5;
let playStart = null; // {wall, time}

function resizeCanvas() {
  if (!S.project) return;
  const { width, height } = S.project.settings;
  const w = Math.round(width * previewScale), h = Math.round(height * previewScale);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const viewer = $('#viewer');
  const k = Math.min((viewer.clientWidth - 16) / width, (viewer.clientHeight - 16) / height);
  canvas.style.width = Math.max(10, width * k) + 'px';
  canvas.style.height = Math.max(10, height * k) + 'px';
  needsDraw = true;
}

function audibleClipsAt(t) {
  const p = S.project;
  return p.clips.filter((c) => {
    if (c.type !== 'media' || c.disabled || isRemapped(c) || t < c.start || t >= c.start + c.duration) return false;
    const m = mediaOf(p, c);
    const tr = p.tracks.find((x) => x.id === c.trackId);
    if (!m || !tr) return false;
    if (tr.kind === 'audio') return m.hasAudio;
    return false;
  });
}

function elementFor(clip) {
  const m = mediaOf(S.project, clip);
  if (!m || m.type === 'image' || m.type === 'lottie') return null;
  const tr = S.project.tracks.find((x) => x.id === clip.trackId);
  return S.pool.video((tr.kind === 'audio' ? 'a:' : 'v:') + clip.id, m);
}

function rawPreviewSource(clip, media) {
  if (media.type === 'image') {
    const img = S.pool.image(media);
    return img.complete && img.naturalWidth ? img : null;
  }
  if (media.type === 'lottie') return S.pool.lottie('v:' + clip.id, media).at(sourceTime(clip, S.time));
  const v = elementFor(clip);
  if (!S.playing || isRemapped(clip) || S.rate < 0) {
    const want = Math.min(sourceTime(clip, S.time), (media.duration || 1) - 0.02);
    if (Math.abs(v.currentTime - want) > 0.5 / S.project.settings.fps && !v.seeking) v.currentTime = want;
  }
  return v.readyState >= 2 ? v : null;
}

function getPreviewSource(clip, media) {
  const src = rawPreviewSource(clip, media);
  if (!src || !clip.effects || !clip.effects.some((f) => f.type === 'ofx' && f.enabled)) return src;
  const fps = S.project.settings.fps;
  const srcKey = media.type === 'image' ? media.id : `${media.id}@${Math.round(sourceTime(clip, S.time) * fps)}`;
  return ofxPreview(S.project, clip, media, src, S.time - clip.start, srcKey);
}

// WebAudio chain per media element for live pan / EQ (export uses the same values through FFmpeg)
let audioCtx = null;
function audioGraph(v, clip) {
  const pan = Math.max(-1, Math.min(1, A.propValue(clip, 'pan', S.time - clip.start) / 100));
  const bass = (clip.audio && clip.audio.bass) || 0, treble = (clip.audio && clip.audio.treble) || 0;
  if (!v._cf && !pan && !bass && !treble) return;
  try {
    if (!v._cf) {
      audioCtx = audioCtx || new AudioContext();
      const src = audioCtx.createMediaElementSource(v);
      const lo = audioCtx.createBiquadFilter();
      lo.type = 'lowshelf';
      lo.frequency.value = 150;
      const hi = audioCtx.createBiquadFilter();
      hi.type = 'highshelf';
      hi.frequency.value = 4000;
      const pn = audioCtx.createStereoPanner();
      src.connect(lo).connect(hi).connect(pn).connect(audioCtx.destination);
      v._cf = { lo, hi, pn };
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    v._cf.lo.gain.value = bass;
    v._cf.hi.gain.value = treble;
    v._cf.pn.pan.value = pan;
  } catch (_) {}
}

function syncPlayback() {
  const p = S.project;
  const t = S.time;
  const live = new Set();
  const active = [...visualClipsAt(p, t).filter((c) => c.type === 'media' && mediaOf(p, c).type === 'video'), ...audibleClipsAt(t)];
  for (const clip of active) {
    const v = elementFor(clip);
    if (!v) continue;
    const key = [...S.pool.videos.entries()].find(([, el]) => el === v)[0];
    if (isRemapped(clip) || S.rate < 0) {
      // frames are driven by seeking in getPreviewSource
      v.muted = true;
      if (!v.paused) v.pause();
      continue;
    }
    live.add(key);
    audioGraph(v, clip);
    const tr = p.tracks.find((x) => x.id === clip.trackId);
    const m = mediaOf(p, clip);
    const vol = Math.max(0, Math.min(1, A.propValue(clip, 'volume', t - clip.start) / 100));
    v.muted = !m.hasAudio || tr.muted || (tr.kind === 'video' && !!clip.muted);
    v.volume = vol;
    v.playbackRate = Math.min(16, (clip.speed || 1) * (S.rate || 1));
    const want = sourceTime(clip, t);
    if (S.playing) {
      if (v.paused) {
        v.currentTime = want;
        v.play().catch(() => {});
      } else if (Math.abs(v.currentTime - want) > 0.25) v.currentTime = want;
    }
  }
  // preroll upcoming clips, pause the rest
  for (const [key, v] of S.pool.videos) {
    if (key.startsWith('still:')) continue;
    if (!live.has(key) && !v.paused) v.pause();
  }
  if (S.playing) {
    for (const c of p.clips) {
      if (c.type === 'media' && c.start > t && c.start - t < 1.2) {
        const v = elementFor(c);
        if (v && v.paused && Math.abs(v.currentTime - c.in) > 0.05 && !v.seeking) v.currentTime = c.in;
      }
    }
  }
}

function frameLoop(now) {
  if (S.project) {
    if (S.playing) {
      const dur = projectDuration();
      let t = playStart.time + ((now - playStart.wall) / 1000) * (S.rate || 1);
      if (t >= dur) {
        t = dur;
        pause();
      } else if (t <= 0) {
        t = 0;
        pause();
      }
      S.time = t;
      updateTimecode();
      updatePlayhead();
      syncPlayback();
      needsDraw = true;
    }
    if (needsDraw) {
      needsDraw = false;
      drawFrame(ctx, S.project, S.time, getPreviewSource, previewScale);
    }
  }
  requestAnimationFrame(frameLoop);
}

function play(rate = 1) {
  if (!S.project) return;
  S.rate = rate;
  if (rate > 0 && S.time >= projectDuration() - 0.01) S.time = 0;
  S.playing = true;
  playStart = { wall: performance.now(), time: S.time };
  $('#btnPlay').textContent = '⏸';
  $('#tcCurrent').title = rate === 1 ? '' : `셔틀 ${rate}x`;
  for (const [, v] of S.pool.videos) if (!v.paused) v.pause();
  syncPlayback();
}

/** Premiere JKL shuttle: L = forward (1x → 2x → 4x → 8x), J = backward, K = stop */
function shuttle(dir) {
  if (!S.playing || Math.sign(S.rate) !== dir) return play(dir);
  play(Math.max(-8, Math.min(8, S.rate * 2)));
  toast(`셔틀 ${S.rate}x`);
}
function pause() {
  S.playing = false;
  S.rate = 1;
  $('#btnPlay').textContent = '▶';
  for (const [, v] of S.pool.videos) v.pause();
  setTime(S.time);
}
function togglePlay() {
  S.playing ? pause() : play(1);
}

function updateTimecode() {
  const fps = S.project.settings.fps;
  $('#tcCurrent').textContent = A.formatTime(S.time, fps);
  $('#tcDuration').textContent = A.formatTime(projectDuration(), fps);
}

// ------------------------------------------------------------------ panels
function renderMediaBin() {
  const bin = $('#mediaDrop');
  const media = S.project.media;
  bin.innerHTML = media.length ? '' : '<div class="empty-hint">파일을 여기로 끌어다 놓거나<br /><b>＋ 가져오기</b>를 누르세요</div>';
  for (const m of media) {
    const card = document.createElement('div');
    card.className = 'media-card';
    card.draggable = true;
    card.title = `${m.name}\n${m.path}\n더블클릭: 재생 헤드 위치에 추가`;
    const icon = { video: '🎬', audio: '🎵', image: '🖼', lottie: '✨' }[m.type];
    const thumb = m.thumb ? `style="background-image:url('${S.pool.cacheUrl(m.thumb)}')"` : '';
    const sub = m.type === 'image' ? `${m.width}×${m.height}` : `${A.formatTime(m.duration, 30).slice(3, 8)}${m.width ? ` · ${m.width}×${m.height}` : ''}`;
    card.innerHTML = `<div class="thumb" ${thumb}>${m.thumb ? '' : icon}</div><div class="meta"><div class="nm">${icon} ${escapeHtml(m.name)}</div><div class="sub">${sub}</div></div><button class="del" title="프로젝트에서 제거">✕</button>`;
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/x-cf-media', m.id);
      e.dataTransfer.effectAllowed = 'copy';
    });
    card.addEventListener('dblclick', async () => {
      const c = await cmd('addClip', { mediaId: m.id, start: S.time });
      select([c.id]);
    });
    card.querySelector('.del').addEventListener('click', (e) => {
      e.stopPropagation();
      const n = S.project.clips.filter((c) => c.mediaId === m.id).length;
      if (!n || confirm(`타임라인에서 사용 중인 클립 ${n}개도 함께 삭제됩니다. 계속할까요?`)) cmd('removeMedia', { mediaId: m.id });
    });
    bin.appendChild(card);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function renderPluginList() {
  const list = $('#ofxList');
  const o = S.ofx;
  list.innerHTML = '';
  if (!o) return;
  if (!o.available) {
    list.innerHTML = `<div class="ofx-note">이 빌드에는 OpenFX 호스트가 포함되어 있지 않습니다.${o.error ? `<br>${escapeHtml(o.error)}` : ''}</div>`;
    return;
  }
  const ok = o.plugins.filter((p) => !p.error);
  if (!ok.length) {
    const dirs = [...o.dirs.defaults, ...o.dirs.user].map((d) => `<code>${escapeHtml(d)}</code>`).join('<br>');
    list.innerHTML = `<div class="ofx-note">설치된 OpenFX 플러그인이 없습니다.<br>검색 위치:<br>${dirs}</div>`;
  }
  for (const p of ok.sort((a, b) => (a.group + a.label).localeCompare(b.group + b.label))) {
    const it = document.createElement('div');
    it.className = 'item';
    it.draggable = true;
    it.title = `${p.id} v${p.version}${p.description ? '\n' + p.description : ''}`;
    it.innerHTML = `⧉&nbsp; ${escapeHtml(p.label)}${p.group ? `<span class="grp">${escapeHtml(p.group)}</span>` : ''}`;
    it.addEventListener('dragstart', (e) => e.dataTransfer.setData('application/x-cf-effect', 'ofx:' + p.id));
    it.addEventListener('click', () => {
      const c = selectedClip();
      if (!c) return toast('먼저 타임라인에서 클립을 선택하세요');
      addEffectUI(c.id, 'ofx:' + p.id).catch(() => {});
    });
    list.appendChild(it);
  }
  const bad = [...o.plugins.filter((p) => p.error).map((p) => ({ name: p.label || p.id, error: p.error })), ...o.problems.map((b) => ({ name: b.bundle.split(/[\\/]/).pop(), error: b.error }))];
  for (const b of bad) {
    const it = document.createElement('div');
    it.className = 'item bad';
    it.title = b.error;
    it.textContent = `⚠ ${b.name} — ${b.error}`;
    list.appendChild(it);
  }
}

async function openPluginFolders() {
  const o = S.ofx || (await loadPlugins());
  const user = [...(o.dirs.user || [])];
  const back = document.createElement('div');
  back.className = 'modal-bg';
  const draw = () => {
    back.innerHTML = `<div class="modal"><div class="mh">OpenFX 플러그인 폴더</div><div class="mb">
      <div class="hint">아래 기본 폴더와 직접 추가한 폴더에서 <code>.ofx.bundle</code>을 찾습니다. 플러그인은 별도 프로세스에서 실행되므로 충돌해도 편집기는 꺼지지 않습니다.</div>
      <h4>기본 폴더</h4>${o.dirs.defaults.map((d) => `<div class="folder-row"><code>${escapeHtml(d)}</code></div>`).join('')}
      <h4>추가한 폴더</h4>${user.map((d, i) => `<div class="folder-row"><code>${escapeHtml(d)}</code><button data-rm="${i}">✕</button></div>`).join('') || '<div class="hint">없음</div>'}
      </div><div class="mf"><button data-act="add">＋ 폴더 추가</button><button data-act="close" class="primary">저장 후 다시 검색</button></div></div>`;
  };
  draw();
  back.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.dataset.rm !== undefined) {
      user.splice(+t.dataset.rm, 1);
      draw();
    } else if (t.dataset.act === 'add') {
      const d = await cf.openFolderDialog({ title: 'OpenFX 플러그인 폴더 선택' });
      if (d && !user.includes(d)) user.push(d);
      draw();
    } else if (t.dataset.act === 'close') {
      back.remove();
      await cmd('setPluginFolders', { folders: user });
      $('#ofxList').innerHTML = '<div class="ofx-note">플러그인을 검색하는 중…</div>';
      await loadPlugins(true);
    } else if (t === back) back.remove();
  });
  $('#modalRoot').append(back);
}

function initLibraryPanels() {
  const fxList = $('#effectList');
  for (const [k, v] of Object.entries(A.EFFECTS)) {
    const it = document.createElement('div');
    it.className = 'item';
    it.draggable = true;
    it.textContent = 'fx  ' + v.label;
    it.addEventListener('dragstart', (e) => e.dataTransfer.setData('application/x-cf-effect', k));
    it.addEventListener('click', () => {
      const c = selectedClip();
      if (!c) return toast('먼저 타임라인에서 클립을 선택하세요');
      addEffectUI(c.id, k).catch(() => {});
    });
    fxList.appendChild(it);
  }
  $('#btnOfxRescan').addEventListener('click', async () => {
    $('#ofxList').innerHTML = '<div class="ofx-note">플러그인을 검색하는 중…</div>';
    const r = await loadPlugins(true);
    toast(`OpenFX 플러그인 ${r.plugins.filter((p) => !p.error).length}개를 찾았습니다`);
  });
  $('#btnOfxFolders').addEventListener('click', openPluginFolders);
  on('plugins', () => {
    renderPluginList();
    renderInspector();
    needsDraw = true;
  });
  loadPlugins(false);
  const prList = $('#presetList');
  for (const [k, v] of Object.entries(A.PRESETS)) {
    const it = document.createElement('div');
    it.className = 'item';
    it.draggable = true;
    it.textContent = '✦  ' + v;
    it.addEventListener('dragstart', (e) => e.dataTransfer.setData('application/x-cf-preset', k));
    it.addEventListener('click', () => {
      const c = selectedClip();
      if (!c) return toast('먼저 타임라인에서 클립을 선택하세요');
      cmd('applyPreset', { clipId: c.id, preset: k });
    });
    prList.appendChild(it);
  }
  document.querySelectorAll('[data-add]').forEach((el) =>
    el.addEventListener('click', async () => {
      const H = S.project.settings.height, W = S.project.settings.width;
      const start = S.time;
      let c;
      switch (el.dataset.add) {
        case 'title':
          c = await cmd('addText', { text: '제목을 입력하세요', start, duration: 4, style: { size: Math.round(H * 0.09) } });
          break;
        case 'subtitle':
          c = await cmd('addText', { text: '자막 텍스트', start, duration: 3, style: { size: Math.round(H * 0.045), weight: 600, strokeWidth: 3 }, transform: { y: Math.round(H * 0.38) } });
          break;
        case 'lowerthird':
          c = await cmd('addText', { text: '홍길동\n크리에이터', start, duration: 5, style: { size: Math.round(H * 0.04), align: 'left', bgColor: '#111827dd', bgPadding: 24 }, transform: { x: -Math.round(W * 0.3), y: Math.round(H * 0.3) } });
          await cmd('applyPreset', { clipId: c.id, preset: 'slideInLeft' });
          break;
        case 'rect':
          c = await cmd('addShape', { kind: 'rect', start, duration: 5, width: Math.round(W * 0.3), height: Math.round(H * 0.2), style: { radius: 24 } });
          break;
        case 'ellipse':
          c = await cmd('addShape', { kind: 'ellipse', start, duration: 5, width: Math.round(H * 0.3), height: Math.round(H * 0.3), fill: '#f43f5e' });
          break;
        case 'solid':
          c = await cmd('addShape', { kind: 'solid', start, duration: 5, fill: '#1f2937' });
          break;
        case 'polygon':
          c = await cmd('addShape', { kind: 'polygon', start, duration: 5, width: Math.round(H * 0.3), height: Math.round(H * 0.3), fill: '#22c55e', style: { points: 6 } });
          break;
        case 'star':
          c = await cmd('addShape', { kind: 'star', start, duration: 5, width: Math.round(H * 0.3), height: Math.round(H * 0.3), fill: '#facc15', style: { points: 5, innerRatio: 45 } });
          break;
        case 'gradient':
          c = await cmd('addShape', { kind: 'solid', start, duration: 5, fill: '#1e3a8a', style: { fillType: 'linear', fill2: '#9333ea', gradientAngle: 135 } });
          break;
        case 'adjustment':
          c = await cmd('addAdjustmentLayer', { start, duration: 5 });
          break;
        case 'null':
          c = await cmd('addNull', { start, duration: 5 });
          break;
        case 'animtitle':
          c = await cmd('addText', { text: '애니메이션 제목', start, duration: 4, style: { size: Math.round(H * 0.09) } });
          await cmd('applyPreset', { clipId: c.id, preset: 'textCascade' });
          break;
      }
      if (c) select([c.id]);
    })
  );
  // tabs
  document.querySelectorAll('.tabs').forEach((nav) =>
    nav.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (!b) return;
      const panel = nav.parentElement;
      nav.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      panel.querySelectorAll('.tab-body').forEach((x) => x.classList.toggle('active', x.dataset.tabBody === b.dataset.tab));
    })
  );
  // drop files onto the bin
  const bin = $('#mediaDrop');
  bin.addEventListener('dragover', (e) => {
    if ([...e.dataTransfer.types].includes('Files')) {
      e.preventDefault();
      bin.classList.add('drag');
    }
  });
  bin.addEventListener('dragleave', () => bin.classList.remove('drag'));
  bin.addEventListener('drop', async (e) => {
    e.preventDefault();
    bin.classList.remove('drag');
    const paths = [...e.dataTransfer.files].map((f) => cf.pathForFile(f)).filter(Boolean);
    if (paths.length) importPaths(paths);
  });
}

async function importPaths(paths) {
  toast(`${paths.length}개 파일 가져오는 중…`);
  const res = await cmd('importMedia', { paths });
  for (const r of res) if (r.error) toast(`${r.path}\n${r.error}`, 'err');
}

// ------------------------------------------------------------------ modals
function modal(title, bodyEl, buttons) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="mh">${title}</div>`;
  const mb = document.createElement('div');
  mb.className = 'mb';
  mb.append(bodyEl);
  const mf = document.createElement('div');
  mf.className = 'mf';
  const close = () => bg.remove();
  for (const b of buttons) {
    const btn = document.createElement('button');
    btn.textContent = b.label;
    if (b.primary) btn.className = 'primary';
    btn.onclick = () => b.onClick(close, btn);
    if (b.id) btn.id = b.id;
    mf.append(btn);
  }
  m.append(mb, mf);
  bg.append(m);
  bg.addEventListener('keydown', (e) => e.stopPropagation());
  $('#modalRoot').append(bg);
  return { close, root: m };
}

function newProjectDialog() {
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="field"><span>이름</span><input type="text" id="npName" value="새 프로젝트" /></div>
    <div class="field"><span>형식</span><select id="npPreset">
      <option value="1920x1080">FHD 1920×1080 (16:9)</option>
      <option value="3840x2160">4K 3840×2160 (16:9)</option>
      <option value="1280x720">HD 1280×720 (16:9)</option>
      <option value="1080x1920">쇼츠/릴스 1080×1920 (9:16)</option>
      <option value="1080x1080">정사각형 1080×1080</option>
      <option value="1080x1350">피드 1080×1350 (4:5)</option>
    </select></div>
    <div class="field"><span>프레임 레이트</span><select id="npFps"><option>24</option><option selected>30</option><option>60</option><option>25</option><option>29.97</option></select></div>`;
  modal('새 프로젝트', body, [
    { label: '취소', onClick: (c) => c() },
    {
      label: '만들기',
      primary: true,
      onClick: async (c) => {
        if (S.dirty && !confirm('저장하지 않은 변경 사항이 있습니다. 계속할까요?')) return;
        const [w, h] = body.querySelector('#npPreset').value.split('x').map(Number);
        await cmd('newProject', { name: body.querySelector('#npName').value, width: w, height: h, fps: +body.querySelector('#npFps').value });
        S.selection.clear();
        setTime(0);
        c();
      },
    },
  ]);
}

let exportCancel = false;
async function exportDialog() {
  if (!projectDuration()) return toast('타임라인이 비어있습니다', 'err');
  const body = document.createElement('div');
  const s = S.project.settings;
  body.innerHTML = `
    <div class="field"><span>형식</span><select id="exFmt">
      <option value="mp4">MP4 (H.264)</option><option value="mov">MOV</option><option value="webm">WebM</option>
      <option value="gif">GIF 애니메이션</option><option value="mp3">MP3 (오디오만)</option><option value="wav">WAV (오디오만)</option>
      <option value="png">PNG (현재 프레임)</option><option value="jpg">JPG (현재 프레임)</option></select></div>
    <div class="field"><span>파일</span><div><input type="text" id="exPath" readonly placeholder="저장 위치 선택" /><button id="exBrowse">찾아보기</button></div></div>
    <div class="field"><span>품질</span><select id="exQ"><option value="14">최고 (큰 용량)</option><option value="18" selected>높음</option><option value="23">표준</option><option value="28">저용량</option></select></div>
    <div class="field"><span>인코딩 속도</span><select id="exPreset"><option value="veryfast">빠름</option><option value="medium" selected>보통</option><option value="slow">느림 (더 작은 파일)</option></select></div>
    <div class="field"><span>범위</span><select id="exRange"><option value="all">전체 시퀀스</option><option value="sel">선택한 클립 범위</option>${S.project.inPoint != null || S.project.outPoint != null ? '<option value="io" selected>인/아웃 구간</option>' : ''}</select></div>
    <div class="muted">${s.width}×${s.height} · ${s.fps}fps · 길이 ${A.formatTime(projectDuration(), s.fps)}</div>
    <div class="progress"><div id="exBar"></div></div>
    <div id="exInfo" class="muted"></div>`;
  const pathIn = body.querySelector('#exPath');
  const fmtSel = body.querySelector('#exFmt');
  const fmt = () => fmtSel.value;
  const kind = () => (['mp4', 'mov', 'webm'].includes(fmt()) ? undefined : fmt());
  fmtSel.onchange = () => {
    if (pathIn.value) pathIn.value = pathIn.value.replace(/\.[^.\\/]+$/, '.' + fmt());
    const still = fmt() === 'png' || fmt() === 'jpg', audio = fmt() === 'mp3' || fmt() === 'wav';
    for (const id of ['#exQ', '#exPreset']) body.querySelector(id).closest('.field').style.display = still || audio || fmt() === 'gif' ? 'none' : '';
    body.querySelector('#exRange').closest('.field').style.display = still ? 'none' : '';
  };
  body.querySelector('#exBrowse').onclick = async () => {
    const p = await cf.exportPathDialog(`${S.project.name}.${fmt()}`, kind());
    if (p) pathIn.value = p;
  };
  const dlg = modal('내보내기', body, [
    { label: '닫기', onClick: (c) => { if (S.exporting) cmd('cancelExport'); c(); } },
    {
      label: '내보내기 시작',
      primary: true,
      id: 'exStart',
      onClick: async (_c, btn) => {
        if (!pathIn.value) {
          const p = await cf.exportPathDialog(`${S.project.name}.${fmt()}`, kind());
          if (!p) return;
          pathIn.value = p;
        }
        let start = 0, end = projectDuration();
        const range = body.querySelector('#exRange').value;
        if (range === 'io') {
          start = S.project.inPoint ?? 0;
          end = S.project.outPoint ?? end;
        } else if (range === 'sel' && S.selection.size) {
          const cl = [...S.selection].map(getClip);
          start = Math.min(...cl.map((c) => c.start));
          end = Math.max(...cl.map((c) => c.start + c.duration));
        }
        btn.disabled = true;
        if (fmt() === 'png' || fmt() === 'jpg') {
          const r = await cmd('exportVideo', { path: pathIn.value, format: fmt(), time: S.time }).catch(() => null);
          btn.disabled = false;
          if (r) {
            body.querySelector('#exInfo').innerHTML = '✅ 프레임 저장 완료 ';
            const b = document.createElement('button');
            b.textContent = '폴더에서 보기';
            b.onclick = () => cf.showItem(pathIn.value);
            body.querySelector('#exInfo').append(b);
          }
          return;
        }
        await cmd('exportVideo', { path: pathIn.value, format: fmt(), crf: +body.querySelector('#exQ').value, preset: body.querySelector('#exPreset').value, start, end, useInOut: false }).catch(() => (btn.disabled = false));
      },
    },
  ]);
  S.exportDialog = { body, dlg };
}

function onExportProgress(p) {
  const d = S.exportDialog;
  if (!d || !document.body.contains(d.body)) return;
  d.body.querySelector('#exBar').style.width = (p.progress * 100).toFixed(1) + '%';
  d.body.querySelector('#exInfo').textContent = `${p.frame} / ${p.frames} 프레임 · ${p.fps.toFixed(1)} fps · 남은 시간 약 ${Math.ceil(p.eta)}초`;
}

async function claudeDialog() {
  const info = await cmd('integrationInfo');
  const body = document.createElement('div');
  body.innerHTML = `
    <div class="hint" style="margin:0">ClipForge는 <b>MCP 서버</b>를 내장하고 있어서, Claude가 이 편집기를 직접 조작할 수 있습니다.
    (미디어 불러오기, 컷 편집, 자막·키프레임·이펙트, 프레임 확인, 내보내기 등) Claude가 한 작업도 화면에 바로 반영되고 Ctrl+Z로 되돌릴 수 있습니다.</div>
    <div class="step"><div class="n">1</div><div style="flex:1"><b>Claude Desktop</b>: 버튼 한 번으로 등록하고 Claude Desktop을 다시 시작하세요.<br/>
      <div style="margin-top:6px;display:flex;gap:6px"><button class="primary" id="ciInstall">Claude Desktop에 자동 등록</button><button id="ciCopyJson">설정 JSON 복사</button></div>
      <div class="muted" style="margin-top:4px;font-size:11px">설정 파일: ${escapeHtml(info.desktopConfigPath)}</div></div></div>
    <div class="step"><div class="n">2</div><div style="flex:1"><b>Claude Code (터미널)</b>: 아래 명령을 실행하세요.
      <pre class="code" id="ciCmd">${escapeHtml(info.claudeCodeCommand)}</pre><button id="ciCopyCmd" style="margin-top:6px">명령 복사</button></div></div>
    <div class="step"><div class="n">3</div><div style="flex:1">Claude에게 이렇게 말해보세요:<br/><i class="muted">"ClipForge에서 바탕화면의 interview.mp4를 불러와서 무음 구간을 잘라내고, 시작 부분에 제목 자막을 넣고, 1080p로 내보내줘"</i></div></div>
    <details><summary class="muted">수동 설정 JSON 보기</summary><pre class="code">${escapeHtml(info.desktopSnippet)}</pre></details>
    ${info.scriptExists ? '' : '<div class="toast err">MCP 스크립트가 아직 빌드되지 않았습니다. 개발 모드라면 <code>npm run build:mcp</code>를 실행하세요.</div>'}
    <div class="muted">로컬 API: 127.0.0.1:${info.apiPort} (이 컴퓨터에서만 접근 가능, 토큰 인증)</div>`;
  body.querySelector('#ciInstall').onclick = async () => {
    try {
      const r = await cmd('installClaudeDesktop');
      toast(`등록 완료: ${r.path}\nClaude Desktop을 완전히 종료 후 다시 실행하세요.`, 'claude');
    } catch (_) {}
  };
  body.querySelector('#ciCopyJson').onclick = () => { cf.copy(info.desktopSnippet); toast('복사했습니다'); };
  body.querySelector('#ciCopyCmd').onclick = () => { cf.copy(info.claudeCodeCommand); toast('복사했습니다'); };
  modal('Claude 연결 (MCP)', body, [{ label: '닫기', primary: true, onClick: (c) => c() }]);
}

// ------------------------------------------------------------------ actions & shortcuts
const actions = {
  new: newProjectDialog,
  importSrt: async () => {
    const f = await cf.openFileDialog({ title: '자막 파일 선택', filters: [{ name: '자막 (.srt, .vtt)', extensions: ['srt', 'vtt'] }] });
    if (!f) return;
    const H = S.project.settings.height;
    const r = await cmd('importSubtitles', { path: f, style: { size: Math.round(H * 0.045), weight: 600, strokeWidth: 3 }, transform: { y: Math.round(H * 0.38) } }).catch(() => null);
    if (r) toast(`자막 ${(r.clipIds || r.clips || []).length || ''}개를 가져왔습니다`);
  },
  exportSrt: async () => {
    const p = await cf.exportPathDialog(`${S.project.name}.srt`, 'srt');
    if (!p) return;
    const r = await cmd('exportSubtitles', { path: p }).catch(() => null);
    if (r) toast(`자막 ${r.count}개를 저장했습니다: ${p}`);
  },
  open: async () => {
    if (S.dirty && !confirm('저장하지 않은 변경 사항이 있습니다. 계속할까요?')) return;
    const r = await cmd('openProject', {});
    if (r && r.missingMedia && r.missingMedia.length) toast(`찾을 수 없는 미디어:\n${r.missingMedia.join('\n')}`, 'err');
    S.selection.clear();
    setTime(0);
    setTimeout(zoomToFit, 50);
  },
  save: async () => { const r = await cmd('saveProject', {}); if (r && r.path) toast('저장됨: ' + r.path); },
  saveAs: async () => { const r = await cmd('saveProject', { saveAs: true }); if (r && r.path) toast('저장됨: ' + r.path); },
  import: async () => { const p = await cf.importDialog(); if (p.length) importPaths(p); },
  export: exportDialog,
  claude: claudeDialog,
  undo: () => cmd('undo'),
  redo: () => cmd('redo'),
  play: togglePlay,
  toStart: () => setTime(0),
  toEnd: () => setTime(projectDuration()),
  prevFrame: () => setTime(S.time - 1 / S.project.settings.fps),
  nextFrame: () => setTime(S.time + 1 / S.project.settings.fps),
  split: async () => {
    const ids = S.selection.size ? [...S.selection] : null;
    const r = await cmd('splitAt', { time: S.time, trackIds: ids ? [...new Set(ids.map((i) => getClip(i).trackId))] : undefined });
    if (!r.newClipIds.length) toast('재생 헤드 위치에 자를 클립이 없습니다');
  },
  snap: () => { S.snap = !S.snap; $('#btnSnap').classList.toggle('active', S.snap); },
  addVideoTrack: () => cmd('addTrack', { kind: 'video' }),
  addAudioTrack: () => cmd('addTrack', { kind: 'audio' }),
  delete: (ripple) => { if (S.selection.size) cmd('deleteClips', { clipIds: [...S.selection], ripple }).then(() => select([])); },
};

function setTool(t) {
  S.tool = t;
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  $('#timeline').classList.toggle('razor', t === 'razor');
  $('#timeline').classList.toggle('trimtool', ['ripple', 'roll', 'slip', 'slide'].includes(t));
}

// ------------------------------------------------------------------ clipboard / in-out / enable
let clipboard = null;
function copyClips() {
  if (!S.selection.size) return;
  clipboard = S.project.clips.filter((c) => S.selection.has(c.id)).map((c) => JSON.parse(JSON.stringify(c)));
  toast(`클립 ${clipboard.length}개 복사됨 (Ctrl+V 붙여넣기 · Ctrl+Alt+V 속성 붙여넣기)`);
}
async function pasteClipsAt(insert) {
  if (!clipboard) return toast('복사한 클립이 없습니다 (Ctrl+C)');
  const r = await cmd('pasteClips', { clips: clipboard, time: S.time, overwrite: !insert });
  const ids = Array.isArray(r) ? r : (r && r.clipIds) || [];
  if (ids.length) select(ids);
}
function pasteAttributesDialog() {
  if (!clipboard || !clipboard.length) return toast('먼저 속성을 가져올 클립을 복사하세요 (Ctrl+C)');
  const targets = [...S.selection].filter((id) => id !== clipboard[0].id);
  if (!targets.length) return toast('속성을 붙여넣을 클립을 선택하세요');
  const items = [['transform', '모션 (위치·크기·회전·불투명도)'], ['effects', '이펙트'], ['keyframes', '키프레임'], ['masks', '마스크'], ['expressions', '익스프레션'], ['audio', '오디오 (볼륨·팬·EQ)'], ['blend', '블렌드 모드'], ['transitions', '트랜지션']];
  const body = document.createElement('div');
  body.innerHTML = `<div class="hint">「${escapeHtml(clipboard[0].name)}」의 속성을 선택한 클립 ${targets.length}개에 붙여넣습니다.</div>` +
    items.map(([k, l]) => `<label style="display:block;margin:4px 0"><input type="checkbox" value="${k}" ${k === 'audio' ? '' : 'checked'}> ${l}</label>`).join('');
  modal('속성 붙여넣기', body, [
    { label: '취소', onClick: (c) => c() },
    { label: '붙여넣기', primary: true, onClick: async (c) => {
      const what = [...body.querySelectorAll('input:checked')].map((i) => i.value);
      if (what.length) await cmd('copyAttributes', { fromClipId: clipboard[0].id, toClipIds: targets, what }).catch(() => {});
      c();
    } },
  ]);
}
function setInOutAt(which) {
  const p = S.project;
  const t = Math.round(S.time * 1000) / 1000;
  if (which === 'in') cmd('setInOut', p.outPoint != null && p.outPoint <= t ? { in: t, out: null } : { in: t });
  else cmd('setInOut', p.inPoint != null && p.inPoint >= t ? { in: null, out: t } : { out: t });
}
function toggleEnabled() {
  const clips = S.project.clips.filter((c) => S.selection.has(c.id));
  if (!clips.length) return;
  const to = clips.some((c) => !c.disabled);
  cmd('updateClips', { updates: clips.map((c) => ({ clipId: c.id, patch: { disabled: to } })) });
}

function initShortcuts() {
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (b && actions[b.dataset.action]) actions[b.dataset.action]();
    const t = e.target.closest('[data-tool]');
    if (t) setTool(t.dataset.tool);
  });
  document.addEventListener('keydown', (e) => {
    if (e.target instanceof Element && e.target.matches('input, textarea, select')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (k === ' ') { e.preventDefault(); togglePlay(); }
    else if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? actions.redo() : actions.undo(); }
    else if (mod && k === 'y') { e.preventDefault(); actions.redo(); }
    else if (mod && k === 'k') { e.preventDefault(); actions.split(); }
    else if (mod && k === 'd') { e.preventDefault(); const c = selectedClip(); if (c) cmd('duplicateClip', { clipId: c.id }).then((d) => select([d.id])); }
    else if (mod && k === 'a') { e.preventDefault(); select(S.project.clips.map((c) => c.id)); }
    else if (mod && k === 'c') { e.preventDefault(); copyClips(); }
    else if (mod && e.altKey && k === 'v') { e.preventDefault(); pasteAttributesDialog(); }
    else if (mod && k === 'v') { e.preventDefault(); pasteClipsAt(e.shiftKey); }
    else if (mod) return;
    else if (e.altKey && k === 'x') cmd('setInOut', { in: null, out: null });
    else if (e.shiftKey && k === 'e') toggleEnabled();
    else if (k === 'j') shuttle(-1);
    else if (k === 'k') pause();
    else if (k === 'l') shuttle(1);
    else if (k === 'i') setInOutAt('in');
    else if (k === 'o') setInOutAt('out');
    else if (k === ';') cmd('liftRange', {}).catch(() => {});
    else if (k === "'") cmd('extractRange', {}).catch(() => {});
    else if (k === 'b') setTool('ripple');
    else if (k === 'n') setTool('roll');
    else if (k === 'y') setTool('slip');
    else if (k === 'u') setTool('slide');
    else if (k === 'delete' || k === 'backspace') { e.preventDefault(); actions.delete(e.shiftKey); }
    else if (k === 'v') setTool('select');
    else if (k === 'c') setTool('razor');
    else if (k === 's') actions.snap();
    else if (k === 'm') cmd('addMarker', { time: S.time });
    else if (k === 'arrowleft') { e.preventDefault(); e.shiftKey ? setTime(S.time - 1) : actions.prevFrame(); }
    else if (k === 'arrowright') { e.preventDefault(); e.shiftKey ? setTime(S.time + 1) : actions.nextFrame(); }
    else if (k === 'home') actions.toStart();
    else if (k === 'end') actions.toEnd();
    else if (k === '=' || k === '+') setZoom(S.pxPerSec * 1.25);
    else if (k === '-') setZoom(S.pxPerSec / 1.25);
    else if (k === '\\') zoomToFit();
    else if (k === 'escape') select([]);
  });
  $('#previewQuality').addEventListener('change', (e) => { previewScale = +e.target.value; resizeCanvas(); });
  new ResizeObserver(resizeCanvas).observe($('#viewer'));
  new ResizeObserver(() => renderTimeline()).observe($('#tlScroll'));
}

// ------------------------------------------------------------------ Claude activity
let liveTimer = null;
function onActivity(a) {
  const log = $('#activityLog');
  const el = document.createElement('div');
  el.className = 'act';
  el.innerHTML = `<span class="tm">${new Date(a.at).toLocaleTimeString()}</span><div class="nm">${escapeHtml(a.name)}</div><div class="ar">${escapeHtml(a.args)}</div>`;
  log.appendChild(el);
  while (log.children.length > 300) log.firstChild.remove();
  const pill = $('#claudeStatus');
  pill.classList.add('live', 'connected');
  pill.querySelector('.label').textContent = 'Claude 편집 중…';
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => {
    pill.classList.remove('live');
    pill.querySelector('.label').textContent = 'Claude 연결됨';
  }, 2500);
}

// Requests from main (originating from Claude via MCP, or the export pipeline)
async function onRendererRequest({ id, name, args }) {
  try {
    let result;
    switch (name) {
      case 'renderFrame': {
        const t = args.time ?? S.time;
        const c = await renderStill(S.project, t, S.pool, args.maxWidth || 1280);
        const fmt = args.format === 'png' ? 'image/png' : 'image/jpeg';
        const data = c.toDataURL(fmt, 0.88);
        result = { mimeType: fmt, data: data.slice(data.indexOf(',') + 1), time: t, width: c.width, height: c.height };
        $('#claudeStatus').classList.add('connected');
        break;
      }
      case 'seek': setTime(+args.time || 0); result = { time: S.time }; break;
      case 'play': play(); result = { playing: true }; break;
      case 'pause': pause(); result = { playing: false, time: S.time }; break;
      case 'getPlayhead': result = { time: S.time, playing: S.playing, selection: [...S.selection] }; break;
      case 'selectClips': select(args.clipIds || []); result = { selection: [...S.selection] }; break;
      case 'startExport': {
        if (S.playing) pause();
        exportCancel = false;
        S.exporting = true;
        toast(`내보내기 시작: ${args.path}`);
        try {
          await runExport(JSON.parse(JSON.stringify(S.project)), args, S.pool, { onProgress: onExportProgress, isCancelled: () => exportCancel });
          toast(`내보내기 완료: ${args.path}`);
          if (S.exportDialog && document.body.contains(S.exportDialog.body)) {
            S.exportDialog.body.querySelector('#exInfo').innerHTML = '✅ 완료! ';
            const b = document.createElement('button');
            b.textContent = '폴더에서 보기';
            b.onclick = () => cf.showItem(args.path);
            S.exportDialog.body.querySelector('#exInfo').append(b);
          }
        } finally {
          S.exporting = false;
        }
        result = { path: args.path };
        break;
      }
      default:
        throw new Error('unknown renderer request ' + name);
    }
    cf.respond(id, true, result);
  } catch (e) {
    cf.respond(id, false, null, e.message === 'cancelled' ? '사용자가 취소했습니다' : e.message);
    if (name === 'startExport' && e.message !== 'cancelled') toast('내보내기 실패: ' + e.message, 'err');
  }
}

// ------------------------------------------------------------------ boot
async function boot() {
  const init = await cf.init();
  S.apiBase = `http://127.0.0.1:${init.apiPort}`;
  S.token = init.token;
  S.pool = new MediaPool(S.apiBase, S.token);
  S.pool.onUpdate = () => (needsDraw = true);
  pluginHooks.onUpdate = () => (needsDraw = true);
  pluginHooks.onError = (msg) => toast(msg, 'err');

  initTimeline();
  initLibraryPanels();
  initShortcuts();

  let firstLoad = true;
  cf.on('project', (st) => {
    const prevSettings = S.project && JSON.stringify(S.project.settings);
    S.project = st.project;
    S.canUndo = st.canUndo;
    S.canRedo = st.canRedo;
    S.filePath = st.filePath;
    S.dirty = st.dirty;
    for (const id of [...S.selection]) if (!getClip(id)) S.selection.delete(id);
    $('#btnUndo').disabled = !S.canUndo;
    $('#btnRedo').disabled = !S.canRedo;
    $('#projectName').textContent = `${S.dirty ? '● ' : ''}${S.project.name}${S.filePath ? '' : ' (저장 안 됨)'}`;
    const s = S.project.settings;
    $('#seqInfo').textContent = `${s.width}×${s.height} · ${s.fps}fps`;
    if (prevSettings !== JSON.stringify(s)) resizeCanvas();
    // garbage-collect media elements of deleted clips
    const keys = new Set();
    for (const c of S.project.clips) keys.add('v:' + c.id).add('a:' + c.id).add('still:' + c.id).add('x:' + c.id);
    S.pool.gc(keys);
    ofxForget(new Set(S.project.clips.map((c) => c.id)));
    renderMediaBin();
    renderTimeline();
    renderInspector();
    updateTimecode();
    needsDraw = true;
    if (firstLoad) {
      firstLoad = false;
      resizeCanvas();
    }
  });
  cf.on('activity', onActivity);
  cf.on('menu', (a) => actions[a] && actions[a]());
  cf.on('renderer-request', onRendererRequest);
  cf.on('export-cancel', () => (exportCancel = true));
  cf.on('export-status', (st) => {
    if (st.state === 'error') toast('내보내기 오류: ' + st.error, 'err');
  });

  on('time', () => {
    updateTimecode();
    needsDraw = true;
    if (!S.playing) renderInspector();
    if (S.playing && playStart) playStart = { wall: performance.now(), time: S.time };
  });
  on('selection', () => {
    renderTimeline();
    renderInspector();
  });
  on('preview-dirty', () => (needsDraw = true));
  on('resync', () => cmd('getProject', { full: true }).then((p) => { S.project = p; renderTimeline(); needsDraw = true; }));

  requestAnimationFrame(frameLoop);
}

boot();
