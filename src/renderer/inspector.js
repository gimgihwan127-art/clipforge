// Inspector ("Effect Controls"): transform, text, shape, effects, transitions, keyframes, project settings.
import { S, emit, cmd, selectedClip, getMedia, setTime, addEffectUI } from './store.js';

const A = window.CFAnim;
const $ = (s) => document.querySelector(s);
const FONTS = [
  ['Pretendard, "Noto Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif', '기본 고딕'],
  ['"Noto Serif KR", "Batang", "AppleMyungjo", serif', '명조'],
  ['"Black Han Sans", "Malgun Gothic", sans-serif', '굵은 제목'],
  ['Arial, Helvetica, sans-serif', 'Arial'],
  ['Impact, "Arial Black", sans-serif', 'Impact'],
  ['Georgia, serif', 'Georgia'],
  ['"Courier New", monospace', 'Courier'],
];

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}

function section(title, ...body) {
  return h('div', { class: 'section' }, h('div', { class: 'sh' }, title), h('div', { class: 'sb' }, ...body));
}

const localTime = (clip) => Math.max(0, Math.min(clip.duration, S.time - clip.start));

/** Generic accessor for a keyframeable property */
function kfAccess(clip, key) {
  const fxm = /^fx\.([^.]+)\.(.+)$/.exec(key);
  const mm = /^mask\.([^.]+)\.(.+)$/.exec(key);
  return {
    value: () => A.propValue(clip, key, localTime(clip)),
    keyed: () => !!(clip.keyframes[key] && clip.keyframes[key].length),
    setLocal(v) {
      if (this.keyed()) {
        const t = localTime(clip);
        const list = clip.keyframes[key].filter((k) => Math.abs(k.t - t) > 1e-3);
        list.push({ t, v, ease: 'linear' });
        clip.keyframes[key] = A.sortKeys(list);
      } else if (key in A.TRANSFORM_PROPS) clip.transform[key] = v;
      else if (key === 'volume') clip.volume = v;
      else if (key === 'reveal') clip.text.reveal = v;
      else if (key === 'pan') clip.pan = v;
      else if (key === 'textAnim') clip.text.animator = { ...(clip.text.animator || {}), progress: v };
      else if (mm) { const m = (clip.masks || []).find((x) => x.id === mm[1]); if (m) m[mm[2]] = v; }
      else if (fxm) clip.effects.find((f) => f.id === fxm[1]).params[fxm[2]] = v;
      emit('preview-dirty');
    },
    commit(v) {
      if (this.keyed()) return cmd('setKeyframe', { clipId: clip.id, property: key, time: localTime(clip), value: v });
      if (key in A.TRANSFORM_PROPS) return cmd('updateClip', { clipId: clip.id, patch: { transform: { [key]: v } } });
      if (key === 'volume') return cmd('updateClip', { clipId: clip.id, patch: { volume: v } });
      if (key === 'reveal') return cmd('updateClip', { clipId: clip.id, patch: { text: { reveal: v } } });
      if (key === 'pan') return cmd('updateClip', { clipId: clip.id, patch: { pan: v } });
      if (key === 'textAnim') return cmd('updateClip', { clipId: clip.id, patch: { text: { animator: { progress: v } } } });
      if (mm) return cmd('updateMask', { clipId: clip.id, maskId: mm[1], [mm[2]]: v });
      if (fxm) return cmd('updateEffect', { clipId: clip.id, effectId: fxm[1], params: { [fxm[2]]: v } });
    },
  };
}

function numInput(value, { min, max, step = 1, onLive, onCommit }) {
  const inp = h('input', { type: 'number', step, value: round(value) });
  if (min !== undefined) inp.min = min;
  if (max !== undefined) inp.max = max;
  inp.addEventListener('change', () => {
    let v = Number(inp.value);
    if (!isFinite(v)) return;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    onCommit(v);
  });
  inp.addEventListener('keydown', (e) => e.stopPropagation());
  return inp;
}

function round(v) {
  return typeof v === 'number' ? Math.round(v * 100) / 100 : v;
}

/** Label that scrubs the value when dragged horizontally (like AE / Premiere) */
function scrubLabel(text, getV, { step = 1, min, max, onLive, onCommit }) {
  const lab = h('label', { title: '좌우로 드래그해서 값 조절' }, text);
  lab.addEventListener('mousedown', (e) => {
    const x0 = e.clientX;
    const v0 = Number(getV()) || 0;
    let v = v0;
    const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
    const mv = (ev) => {
      v = v0 + (ev.clientX - x0) * step * mult;
      if (min !== undefined) v = Math.max(min, v);
      if (max !== undefined) v = Math.min(max, v);
      v = Math.round(v * 100) / 100;
      onLive(v);
      const inp = lab.parentElement.querySelector('input[type=number]');
      if (inp) inp.value = v;
    };
    const up = () => {
      window.removeEventListener('mousemove', mv);
      window.removeEventListener('mouseup', up);
      if (v !== v0) onCommit(v);
    };
    window.addEventListener('mousemove', mv);
    window.addEventListener('mouseup', up);
  });
  return lab;
}

const exprOpen = new Set();

function exprRow(clip, key) {
  const cur = (clip.expressions && clip.expressions[key]) || '';
  const inp = h('input', { type: 'text', value: cur, placeholder: 'wiggle(2, 20)', spellcheck: 'false', class: 'expr-in' });
  inp.addEventListener('keydown', (e) => e.stopPropagation());
  inp.onchange = () =>
    cmd('setExpression', { clipId: clip.id, property: key, expression: inp.value.trim() })
      .then(() => { if (!inp.value.trim()) exprOpen.delete(clip.id + '|' + key); })
      .catch(() => {});
  const close = h('button', {
    title: '익스프레션 삭제',
    onclick: () => { exprOpen.delete(clip.id + '|' + key); cur ? cmd('setExpression', { clipId: clip.id, property: key, expression: '' }) : renderInspector(); },
  }, '✕');
  return h('div', { class: 'prow expr-row' }, h('span', { class: 'expr-label' }, '='), inp, close);
}

function kfRow(clip, key, label, def = {}) {
  const expr = !!(clip.expressions && clip.expressions[key]);
  const acc = kfAccess(clip, key);
  const keyed = acc.keyed();
  const lt = localTime(clip);
  const list = clip.keyframes[key] || [];
  const atKey = list.some((k) => Math.abs(k.t - lt) < 1e-3);
  const sw = h('button', {
    class: 'sw' + (keyed ? ' on' : ''),
    title: keyed ? '키프레임 끄기 (모두 삭제)' : '키프레임 켜기 (스톱워치)',
    onclick: async () => {
      if (keyed) {
        const v = acc.value();
        await cmd('removeKeyframe', { clipId: clip.id, property: key });
        if (key in A.TRANSFORM_PROPS) await cmd('updateClip', { clipId: clip.id, patch: { transform: { [key]: v } } });
      } else await cmd('setKeyframe', { clipId: clip.id, property: key, time: lt, value: acc.value() });
    },
  }, '⏱');
  const nav = h('div', { class: 'kfnav' },
    h('button', { title: '이전 키프레임', onclick: () => { const p = list.filter((k) => k.t < lt - 1e-3).pop(); if (p) setTime(clip.start + p.t); } }, '◀'),
    h('button', {
      class: atKey ? 'has' : '',
      title: '키프레임 추가/삭제',
      onclick: () => atKey
        ? cmd('removeKeyframe', { clipId: clip.id, property: key, time: list.find((k) => Math.abs(k.t - lt) < 1e-3).t })
        : cmd('setKeyframe', { clipId: clip.id, property: key, time: lt, value: acc.value() }),
    }, '◆'),
    h('button', { title: '다음 키프레임', onclick: () => { const n = list.find((k) => k.t > lt + 1e-3); if (n) setTime(clip.start + n.t); } }, '▶'),
    h('button', {
      class: expr ? 'has expr' : 'expr',
      title: '익스프레션 (예: wiggle(2, 20), value + time*45, loopOut("pingpong"))',
      onclick: () => { exprOpen.add(clip.id + '|' + key); renderInspector(); },
    }, '='),
  );
  const opts = { step: def.step || 1, min: def.min, max: def.max, onLive: (v) => acc.setLocal(v), onCommit: (v) => acc.commit(v) };
  const row = h('div', { class: 'prow' }, sw, scrubLabel(label, () => acc.value(), opts), numInput(acc.value(), opts), nav);
  const extra = expr || exprOpen.has(clip.id + '|' + key) ? [exprRow(clip, key)] : [];
  if (keyed) {
    const easeSel = h('select', { title: '현재 구간 이징', style: 'grid-column: 2 / 4; font-size: 11px' },
      ...Object.keys(A.EASINGS).map((e) => h('option', { value: e }, e)));
    const prev = list.filter((k) => k.t <= lt + 1e-3).pop();
    if (prev) {
      easeSel.value = prev.ease || 'linear';
      easeSel.addEventListener('change', () => cmd('setKeyframes', {
        clipId: clip.id, property: key,
        keyframes: list.map((k) => ({ time: k.t, value: k.v, ease: k === prev ? easeSel.value : k.ease })),
      }));
      return [row, h('div', { class: 'prow' }, h('span'), easeSel), ...extra];
    }
  }
  return [row, ...extra];
}

function plainRow(label, input) {
  return h('div', { class: 'prow nokf' }, h('label', {}, label), input);
}

function patch(clip, p) {
  return cmd('updateClip', { clipId: clip.id, patch: p });
}

function textInspector(clip) {
  const t = clip.text;
  const content = h('textarea', { rows: 3 }, t.content);
  content.addEventListener('keydown', (e) => e.stopPropagation());
  content.addEventListener('input', () => { t.content = content.value; emit('preview-dirty'); });
  content.addEventListener('change', () => patch(clip, { text: { content: content.value }, name: content.value.slice(0, 20) }));
  const font = h('select', {}, ...FONTS.map(([v, l]) => h('option', { value: v }, l)));
  font.value = FONTS.some(([v]) => v === t.font) ? t.font : FONTS[0][0];
  font.onchange = () => patch(clip, { text: { font: font.value } });
  const color = (k) => {
    const i = h('input', { type: 'color', value: t[k] || '#000000' });
    i.oninput = () => { t[k] = i.value; emit('preview-dirty'); };
    i.onchange = () => patch(clip, { text: { [k]: i.value } });
    return i;
  };
  const n = (k, o = {}) => numInput(t[k], { ...o, onCommit: (v) => patch(clip, { text: { [k]: v } }) });
  const align = h('select', {}, h('option', { value: 'left' }, '왼쪽'), h('option', { value: 'center' }, '가운데'), h('option', { value: 'right' }, '오른쪽'));
  align.value = t.align;
  align.onchange = () => patch(clip, { text: { align: align.value } });
  const bgOn = h('input', { type: 'checkbox' });
  bgOn.checked = !!t.bgColor;
  bgOn.onchange = () => patch(clip, { text: { bgColor: bgOn.checked ? '#000000aa' : '' } });
  const bgCol = h('input', { type: 'color', value: (t.bgColor || '#000000').slice(0, 7) });
  bgCol.onchange = () => patch(clip, { text: { bgColor: bgCol.value + 'cc' } });
  const weight = h('select', {}, ...[300, 400, 500, 700, 900].map((w) => h('option', { value: w }, String(w))));
  weight.value = t.weight;
  weight.onchange = () => patch(clip, { text: { weight: +weight.value } });
  return section('텍스트',
    content,
    plainRow('글꼴', font),
    plainRow('크기', n('size', { min: 4, max: 1000 })),
    plainRow('굵기', weight),
    plainRow('색상', color('color')),
    plainRow('정렬', align),
    plainRow('외곽선 색', color('strokeColor')),
    plainRow('외곽선 두께', n('strokeWidth', { min: 0, max: 50 })),
    plainRow('배경 상자', h('div', { style: 'display:flex;gap:6px;align-items:center' }, bgOn, bgCol)),
    plainRow('자간', n('letterSpacing', { min: -20, max: 100 })),
    plainRow('행간', n('lineHeight', { min: 0.5, max: 4, step: 0.05 })),
    ...kfRow(clip, 'reveal', '표시 (%)', { min: 0, max: 100 }),
    ...textAnimatorRows(clip),
  );
}

const TEXT_ANIM_LABELS = { none: '없음', fade: '페이드', slideUp: '위로 등장', slideDown: '아래로 등장', scale: '크기', rotate: '회전', blur: '블러', tracking: '자간 벌리기' };
function textAnimatorRows(clip) {
  const an = clip.text.animator || { type: 'none', spread: 30 };
  const type = h('select', {}, ...A.TEXT_ANIMATORS.map((k) => h('option', { value: k }, TEXT_ANIM_LABELS[k] || k)));
  type.value = an.type || 'none';
  type.onchange = () => patch(clip, { text: { animator: { type: type.value } } });
  const rows = [h('div', { class: 'hint', style: 'margin:8px 0 2px' }, '텍스트 애니메이터 (글자별)'), plainRow('종류', type)];
  if (an.type && an.type !== 'none') {
    rows.push(plainRow('글자 간격 (%)', numInput(an.spread ?? 30, { min: 0, max: 100, onCommit: (v) => patch(clip, { text: { animator: { spread: v } } }) })));
    rows.push(...kfRow(clip, 'textAnim', '진행 (%)', { min: 0, max: 100 }));
  }
  return rows;
}

function shapeInspector(clip) {
  const s = clip.shape;
  const kind = h('select', {}, h('option', { value: 'rect' }, '사각형'), h('option', { value: 'ellipse' }, '원/타원'),
    h('option', { value: 'polygon' }, '다각형'), h('option', { value: 'star' }, '별'));
  kind.value = s.kind;
  kind.onchange = () => patch(clip, { shape: { kind: kind.value } });
  const n = (k, o = {}) => numInput(s[k], { ...o, onCommit: (v) => patch(clip, { shape: { [k]: v } }) });
  const col = (k) => {
    const i = h('input', { type: 'color', value: s[k] || '#000000' });
    i.oninput = () => { s[k] = i.value; emit('preview-dirty'); };
    i.onchange = () => patch(clip, { shape: { [k]: i.value } });
    return i;
  };
  const fillType = h('select', {}, h('option', { value: 'solid' }, '단색'), h('option', { value: 'linear' }, '선형 그라디언트'), h('option', { value: 'radial' }, '방사형 그라디언트'));
  fillType.value = s.fillType || 'solid';
  fillType.onchange = () => patch(clip, { shape: { fillType: fillType.value } });
  const rows = [plainRow('모양', kind), plainRow('너비', n('width', { min: 1 })), plainRow('높이', n('height', { min: 1 }))];
  if (s.kind === 'polygon' || s.kind === 'star') rows.push(plainRow('꼭짓점 수', n('points', { min: 3, max: 64 })));
  if (s.kind === 'star') rows.push(plainRow('안쪽 반지름 (%)', n('innerRatio', { min: 1, max: 100 })));
  rows.push(plainRow('채우기', fillType), plainRow('색상', col('fill')));
  if (s.fillType && s.fillType !== 'solid') {
    rows.push(plainRow('끝 색상', col('fill2')));
    if (s.fillType === 'linear') rows.push(plainRow('각도 (°)', n('gradientAngle')));
  }
  if (s.kind === 'rect') rows.push(plainRow('모서리 둥글기', n('radius', { min: 0 })));
  rows.push(plainRow('외곽선 색', col('strokeColor')), plainRow('외곽선 두께', n('strokeWidth', { min: 0 })));
  return section('도형', ...rows);
}

const isBig = (v) => typeof v !== 'number' || !isFinite(v) || Math.abs(v) > 1e9;
const toHex = (arr) => '#' + [0, 1, 2].map((i) => Math.round(Math.max(0, Math.min(1, Number(arr[i]) || 0)) * 255).toString(16).padStart(2, '0')).join('');
const fromHex = (hex, alpha) => {
  const [r, g, b] = A.hexToRgb(hex).map((v) => +(v / 255).toFixed(4));
  return alpha === undefined ? [r, g, b] : [r, g, b, alpha];
};

/** Controls for one OpenFX plugin parameter */
function ofxParamRows(clip, fx, pd) {
  const name = pd.name;
  const cur = () => (fx.params[name] !== undefined ? fx.params[name] : fx.defaults[name]);
  const set = (v) => cmd('updateEffect', { clipId: clip.id, effectId: fx.id, params: { [name]: v } });
  const label = pd.label || name;
  const tip = (el) => { if (pd.hint) el.title = pd.hint; return el; };
  switch (pd.type) {
    case 'double':
    case 'int': {
      const lo = !isBig(pd.displayMin) ? pd.displayMin : !isBig(pd.min) ? pd.min : undefined;
      const hi = !isBig(pd.displayMax) ? pd.displayMax : !isBig(pd.max) ? pd.max : undefined;
      const step = pd.type === 'int' ? 1 : lo !== undefined && hi !== undefined ? Math.max(0.001, +((hi - lo) / 200).toPrecision(2)) : 0.01;
      const rows = kfRow(clip, `fx.${fx.id}.${name}`, label, { min: isBig(pd.min) ? undefined : pd.min, max: isBig(pd.max) ? undefined : pd.max, step });
      tip(rows[0]);
      return rows;
    }
    case 'bool': {
      const i = h('input', { type: 'checkbox' });
      i.checked = !!Number(cur());
      i.onchange = () => set(i.checked ? 1 : 0);
      return [tip(plainRow(label, i))];
    }
    case 'choice': {
      const sel = h('select', {}, ...(pd.options || []).map((o, k) => h('option', { value: k }, o)));
      sel.value = String(Math.round(Number(cur()) || 0));
      sel.onchange = () => set(Number(sel.value));
      return [tip(plainRow(label, sel))];
    }
    case 'rgb':
    case 'rgba': {
      const v = [].concat(cur());
      const i = h('input', { type: 'color', value: toHex(v) });
      i.onchange = () => set(fromHex(i.value, pd.type === 'rgba' ? (v[3] ?? 1) : undefined));
      return [tip(plainRow(label, i))];
    }
    case 'double2d':
    case 'int2d':
    case 'double3d':
    case 'int3d': {
      const v = [].concat(cur());
      const n = pd.type.endsWith('3d') ? 3 : 2;
      const step = pd.type.startsWith('int') ? 1 : 0.01;
      const box = h('div', { style: 'display:flex;gap:4px' });
      for (let k = 0; k < n; k++) {
        box.append(numInput(v[k] ?? 0, { step, onCommit: (x) => { const nv = v.slice(0, n); nv[k] = x; set(nv); } }));
      }
      return [tip(plainRow(label, box))];
    }
    case 'string': {
      const i = h('input', { type: 'text', value: cur() || '' });
      i.addEventListener('keydown', (e) => e.stopPropagation());
      i.onchange = () => set(i.value);
      return [tip(plainRow(label, i))];
    }
    case 'group':
      return [h('div', { class: 'hint', style: 'margin:8px 0 2px' }, label)];
    default:
      return [];
  }
}

function lutFileRow(clip, fx) {
  const file = fx.params.file || '';
  const btn = h('button', {
    onclick: async () => {
      const f = await window.cf.openFileDialog({ title: 'LUT 파일 선택', filters: [{ name: 'LUT (.cube)', extensions: ['cube'] }] });
      if (f) cmd('updateEffect', { clipId: clip.id, effectId: fx.id, params: { file: f } }).catch(() => {});
    },
  }, '찾아보기…');
  const name = h('span', { title: file }, file ? file.split(/[\\/]/).pop() : '선택된 파일 없음');
  return plainRow('LUT 파일', h('div', { class: 'fx-file' }, name, btn));
}

function effectsInspector(clip) {
  const blocks = clip.effects.map((fx) => {
    const en = h('input', { type: 'checkbox' });
    en.checked = fx.enabled;
    en.onchange = () => cmd('updateEffect', { clipId: clip.id, effectId: fx.id, enabled: en.checked });
    const rows = [];
    let title;
    if (fx.type === 'ofx') {
      title = '⧉ ' + fx.label;
      const plugin = S.ofx && S.ofx.plugins.find((p) => p.id === fx.plugin && !p.error);
      if (!plugin) {
        rows.push(h('div', { class: 'fx-warn' }, S.ofx ? `이 컴퓨터에서 플러그인(${fx.plugin})을 찾을 수 없어 적용되지 않습니다.` : '플러그인 목록을 불러오는 중…'));
      } else {
        for (const pd of plugin.params) if (pd.name in (fx.defaults || {}) || pd.type === 'group') rows.push(...ofxParamRows(clip, fx, pd));
      }
    } else {
      const def = A.EFFECTS[fx.type];
      title = 'fx ' + def.label;
      for (const [p, pd] of Object.entries(def.params)) {
        if (pd.type === 'file') rows.push(lutFileRow(clip, fx));
        else if (pd.type === 'choice') {
          const sel = h('select', {}, ...pd.options.map((o, k) => h('option', { value: k }, o)));
          sel.value = String(Math.round(Number(fx.params[p] ?? pd.def) || 0));
          sel.onchange = () => cmd('updateEffect', { clipId: clip.id, effectId: fx.id, params: { [p]: Number(sel.value) } });
          rows.push(h('div', { class: 'prow' }, h('span'), h('label', {}, pd.label), sel, h('span')));
        }
        else if (pd.type === 'color') {
          const i = h('input', { type: 'color', value: fx.params[p] });
          i.oninput = () => { fx.params[p] = i.value; emit('preview-dirty'); };
          i.onchange = () => cmd('updateEffect', { clipId: clip.id, effectId: fx.id, params: { [p]: i.value } });
          rows.push(h('div', { class: 'prow' }, h('span'), h('label', {}, pd.label), i, h('span')));
        } else rows.push(...kfRow(clip, `fx.${fx.id}.${p}`, pd.label, pd));
      }
    }
    return h('div', { class: 'section' },
      h('div', { class: 'sh fx-head' }, en, title,
        h('button', { class: 'x danger', title: '이펙트 삭제', onclick: () => cmd('removeEffect', { clipId: clip.id, effectId: fx.id }) }, '✕')),
      h('div', { class: 'sb' }, ...rows));
  });
  const plugins = clip.type === 'media' && S.ofx ? S.ofx.plugins.filter((p) => !p.error) : [];
  const add = h('select', {}, h('option', { value: '' }, '+ 이펙트 추가…'),
    ...Object.entries(A.EFFECTS).map(([k, v]) => h('option', { value: k }, v.label)),
    plugins.length ? h('optgroup', { label: 'OpenFX 플러그인' }, ...plugins.map((p) => h('option', { value: 'ofx:' + p.id }, p.label))) : null);
  add.onchange = () => add.value && addEffectUI(clip.id, add.value).catch(() => {}).finally(() => (add.value = ''));
  return [h('div', { style: 'margin:6px 0' }, add), ...blocks];
}

function clipInspector(clip) {
  const media = clip.mediaId ? getMedia(clip.mediaId) : null;
  const track = S.project.tracks.find((t) => t.id === clip.trackId);
  const isAudioOnly = track.kind === 'audio' || (media && media.type === 'audio');
  const root = [];
  const special = clip.type === 'null' || clip.type === 'adjustment';
  const typeLabel = clip.type === 'text' ? '텍스트' : clip.type === 'shape' ? '도형' : clip.type === 'null' ? '널' : clip.type === 'adjustment' ? '조정' : media ? { video: '비디오', audio: '오디오', image: '이미지', lottie: 'Lottie' }[media.type] : '';
  const nameIn = h('input', { type: 'text', value: clip.name, style: 'flex:1' });
  nameIn.addEventListener('keydown', (e) => e.stopPropagation());
  nameIn.onchange = () => patch(clip, { name: nameIn.value });
  root.push(h('div', { class: 'clip-title' }, h('span', { class: 'badge' }, typeLabel), nameIn));

  const timing = [
    plainRow('시작 (초)', numInput(clip.start, { min: 0, step: 0.01, onCommit: (v) => patch(clip, { start: v, overwrite: true }) })),
    plainRow('길이 (초)', numInput(clip.duration, { min: 0.01, step: 0.01, onCommit: (v) => patch(clip, { duration: v, allowOverlap: true }) })),
  ];
  if (media && media.type !== 'image') {
    timing.push(plainRow('소스 시작 (초)', numInput(clip.in, { min: 0, step: 0.01, onCommit: (v) => patch(clip, { in: v }) })));
    timing.push(plainRow('속도 (%)', numInput(clip.speed * 100, { min: 10, max: 1600, step: 5, onCommit: (v) => patch(clip, { speed: v / 100, duration: (clip.duration * clip.speed) / (v / 100), allowOverlap: true }) })));
  }
  const en = h('input', { type: 'checkbox' });
  en.checked = !clip.disabled;
  en.onchange = () => patch(clip, { disabled: !en.checked });
  timing.push(plainRow('사용 (Shift+E)', en));
  root.push(section('클립', ...timing));

  if (!isAudioOnly) {
    root.push(section('모션',
      ...kfRow(clip, 'x', '위치 X'), ...kfRow(clip, 'y', '위치 Y'),
      ...kfRow(clip, 'scale', '크기 (%)', { min: 0 }), ...kfRow(clip, 'rotation', '회전 (°)'),
      ...kfRow(clip, 'opacity', '불투명도 (%)', { min: 0, max: 100 }),
      ...(clip.type === 'adjustment' ? [] : [...kfRow(clip, 'anchorX', '기준점 X'), ...kfRow(clip, 'anchorY', '기준점 Y')]),
      h('div', { class: 'row-btns' },
        h('button', { onclick: () => patch(clip, { transform: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100, anchorX: 0, anchorY: 0 } }) }, '초기화'),
        media && media.width ? h('button', { onclick: () => {
          const W = S.project.settings.width, H = S.project.settings.height;
          const fit = Math.min(W / media.width, H / media.height);
          const fill = Math.max(W / media.width, H / media.height);
          patch(clip, { transform: { scale: Math.round((fill / fit) * 10000) / 100, x: 0, y: 0 } });
        } }, '화면 채우기') : null)));
    const blend = h('select', {}, ...A.BLEND_MODES.map((b) => h('option', { value: b }, b)));
    blend.value = clip.blendMode || 'normal';
    blend.onchange = () => patch(clip, { blendMode: blend.value });
    const comp = [plainRow('블렌드 모드', blend)];
    // parenting (After Effects pick-whip)
    const parents = S.project.clips.filter((c) => c.id !== clip.id && c.type !== 'adjustment' && S.project.tracks.find((t) => t.id === c.trackId)?.kind === 'video');
    const par = h('select', {}, h('option', { value: '' }, '없음'), ...parents.map((c) => h('option', { value: c.id }, (c.type === 'null' ? '◎ ' : '') + c.name)));
    par.value = clip.parentId || '';
    par.onchange = () => patch(clip, { parentId: par.value });
    comp.push(plainRow('부모 레이어', par));
    if (!special) {
      const MATTE_LABELS = { none: '없음', alpha: '알파 매트', alphaInverted: '알파 반전 매트', luma: '루마 매트', lumaInverted: '루마 반전 매트' };
      const matte = h('select', { title: '바로 위 비디오 트랙의 클립을 매트로 사용합니다' }, ...A.MATTES.map((m) => h('option', { value: m }, MATTE_LABELS[m] || m)));
      matte.value = clip.matte || 'none';
      matte.onchange = () => patch(clip, { matte: matte.value });
      comp.push(plainRow('트랙 매트', matte));
    }
    root.push(section('합성', ...comp));
    if (!special) root.push(masksInspector(clip));
  }
  if (media && (media.type === 'video' || media.type === 'lottie')) {
    const remapped = !!(clip.keyframes.timeRemap && clip.keyframes.timeRemap.length);
    root.push(section('시간 리매핑',
      ...(remapped ? kfRow(clip, 'timeRemap', '소스 시간 (초)', { min: 0, step: 0.01 }) : []),
      h('div', { class: 'row-btns' },
        h('button', { title: '재생헤드 위치에 2초 정지 화면을 끼워 넣고 뒤 클립을 밉니다', onclick: () => cmd('freezeFrame', { clipId: clip.id, time: S.time, duration: 2 }) }, '❄ 정지 프레임 삽입'),
        h('button', { title: '재생헤드부터 클립 끝까지 정지 화면으로', onclick: () => cmd('freezeFrame', { clipId: clip.id, time: S.time }) }, '❄ 나머지 고정'),
        h('button', { onclick: () => cmd('reverseClip', { clipId: clip.id }) }, '⇆ 역재생'),
        remapped ? h('button', { onclick: () => cmd('clearTimeRemap', { clipId: clip.id }) }, '원래대로') : h('button', {
          title: '소스 시간 키프레임으로 속도 램프를 만듭니다',
          onclick: () => cmd('setKeyframes', { clipId: clip.id, property: 'timeRemap', keyframes: [
            { time: 0, value: clip.in, ease: 'easeInOut' },
            { time: clip.duration, value: clip.in + clip.duration * clip.speed, ease: 'linear' }] }),
        }, '⏱ 리매핑 켜기')),
      remapped ? h('div', { class: 'hint' }, '시간 리매핑 중에는 소리가 나지 않습니다.') : null));
  }
  if (clip.type === 'text') root.push(textInspector(clip));
  if (clip.type === 'shape') root.push(shapeInspector(clip));

  if (media && media.hasAudio) {
    const mute = h('input', { type: 'checkbox' });
    mute.checked = !!clip.muted;
    mute.onchange = () => patch(clip, { muted: mute.checked });
    const rows = [...kfRow(clip, 'volume', '볼륨 (%)', { min: 0, max: 400 }), ...kfRow(clip, 'pan', '팬 (L/R)', { min: -100, max: 100 })];
    const eq = (k) => numInput((clip.audio && clip.audio[k]) || 0, { min: -24, max: 24, step: 0.5, onCommit: (v) => patch(clip, { audio: { [k]: v } }) });
    rows.push(plainRow('저음 EQ (dB)', eq('bass')), plainRow('고음 EQ (dB)', eq('treble')));
    rows.push(h('div', { class: 'row-btns' }, h('button', { title: '최대 피크를 -1 dB로 맞춥니다', onclick: () => cmd('normalizeAudio', { clipIds: [clip.id] }) }, '📈 노멀라이즈')));
    if (track.kind === 'video') {
      rows.push(plainRow('오디오 끄기', mute));
      rows.push(h('div', { class: 'row-btns' }, h('button', { onclick: () => cmd('detachAudio', { clipId: clip.id }) }, '오디오 분리 → 오디오 트랙')));
    }
    rows.push(h('div', { class: 'row-btns' }, h('button', { onclick: () => silenceCut(clip) }, '🔇 무음 구간 자동 제거')));
    root.push(section('오디오', ...rows));
  }

  // transitions
  const trRows = ['transitionIn', 'transitionOut'].map((k) => {
    const sel = h('select', {}, ...A.TRANSITIONS.map((t) => h('option', { value: t }, t)));
    sel.value = clip[k].type;
    sel.onchange = () => patch(clip, { [k]: { type: sel.value } });
    const d = numInput(clip[k].duration, { min: 0.05, max: 10, step: 0.05, onCommit: (v) => patch(clip, { [k]: { duration: v } }) });
    return plainRow(k === 'transitionIn' ? '시작 트랜지션' : '끝 트랜지션', h('div', { style: 'display:flex;gap:4px' }, sel, d));
  });
  root.push(section('트랜지션', ...trRows));

  if (!isAudioOnly && clip.type !== 'null') {
    const fxSec = h('div', { class: 'section' }, h('div', { class: 'sh' }, '이펙트'), h('div', { class: 'sb' }, ...effectsInspector(clip)));
    root.push(fxSec);
    const pre = h('select', {}, h('option', { value: '' }, '프리셋 적용…'), ...Object.entries(A.PRESETS).map(([k, v]) => h('option', { value: k }, v)));
    pre.onchange = () => pre.value && cmd('applyPreset', { clipId: clip.id, preset: pre.value });
    root.push(section('애니메이션 프리셋', pre));
  }
  root.push(h('div', { class: 'row-btns', style: 'margin:8px 0' },
    h('button', { onclick: () => cmd('duplicateClip', { clipId: clip.id }) }, '복제'),
    h('button', { onclick: () => cmd('splitClip', { clipId: clip.id, time: S.time }) }, '재생헤드에서 분할'),
    h('button', { class: 'danger', onclick: () => cmd('deleteClips', { clipIds: [clip.id] }) }, '삭제')));
  return root;
}

function masksInspector(clip) {
  const masks = clip.masks || [];
  const blocks = masks.map((m) => {
    const inv = h('input', { type: 'checkbox', title: '반전' });
    inv.checked = !!m.invert;
    inv.onchange = () => cmd('updateMask', { clipId: clip.id, maskId: m.id, invert: inv.checked });
    const mode = h('select', {}, h('option', { value: 'add' }, '더하기'), h('option', { value: 'subtract' }, '빼기'), h('option', { value: 'intersect' }, '교차'));
    mode.value = m.mode || 'add';
    mode.onchange = () => cmd('updateMask', { clipId: clip.id, maskId: m.id, mode: mode.value });
    const k = (p) => `mask.${m.id}.${p}`;
    const rows = [
      plainRow('모드', mode), plainRow('반전', inv),
      ...kfRow(clip, k('x'), '위치 X'), ...kfRow(clip, k('y'), '위치 Y'),
      ...(m.shape === 'path' ? [] : [...kfRow(clip, k('width'), '너비', { min: 0 }), ...kfRow(clip, k('height'), '높이', { min: 0 })]),
      ...kfRow(clip, k('rotation'), '회전 (°)'),
      ...kfRow(clip, k('feather'), '페더 (px)', { min: 0 }),
      ...kfRow(clip, k('opacity'), '불투명도 (%)', { min: 0, max: 100 }),
      ...kfRow(clip, k('expansion'), '확장 (px)'),
    ];
    return h('div', { class: 'mask-block' },
      h('div', { class: 'mask-head' }, (m.shape === 'rect' ? '▭ ' : m.shape === 'ellipse' ? '◯ ' : '✎ ') + m.name,
        h('button', { class: 'x danger', title: '마스크 삭제', onclick: () => cmd('removeMask', { clipId: clip.id, maskId: m.id }) }, '✕')),
      ...rows);
  });
  return section('마스크',
    h('div', { class: 'row-btns' },
      h('button', { onclick: () => cmd('addMask', { clipId: clip.id, shape: 'ellipse' }) }, '◯ 타원 마스크'),
      h('button', { onclick: () => cmd('addMask', { clipId: clip.id, shape: 'rect', feather: 0 }) }, '▭ 사각형 마스크')),
    ...blocks);
}

async function silenceCut(clip) {
  const res = await cmd('analyzeMedia', { mediaId: clip.mediaId, analyses: ['silence'], minSilence: 0.6 });
  const ranges = [];
  for (const s of res.silences) {
    const end = s.end === null ? clip.in + clip.duration * clip.speed : s.end;
    // source -> timeline; keep 0.1s padding on both sides
    const a = clip.start + (s.start - clip.in) / clip.speed + 0.1;
    const b = clip.start + (end - clip.in) / clip.speed - 0.1;
    const ca = Math.max(a, clip.start), cb = Math.min(b, clip.start + clip.duration);
    if (cb - ca > 0.2) ranges.push({ start: ca, end: cb });
  }
  if (!ranges.length) return alert('제거할 무음 구간이 없습니다.');
  const total = ranges.reduce((s, r) => s + r.end - r.start, 0);
  if (!confirm(`무음 구간 ${ranges.length}개 (총 ${total.toFixed(1)}초)를 잘라내고 뒤의 클립을 당길까요?\n(모든 트랙에 적용, Ctrl+Z로 되돌리기 가능)`)) return;
  await cmd('removeRanges', { ranges });
}

function projectInspector() {
  const p = S.project;
  const s = p.settings;
  const name = h('input', { type: 'text', value: p.name });
  name.addEventListener('keydown', (e) => e.stopPropagation());
  name.onchange = () => cmd('setSettings', { name: name.value });
  const bg = h('input', { type: 'color', value: s.background });
  bg.onchange = () => cmd('setSettings', { background: bg.value });
  const presets = [
    ['FHD 16:9', 1920, 1080], ['4K UHD', 3840, 2160], ['HD 720p', 1280, 720],
    ['쇼츠/릴스 9:16', 1080, 1920], ['정사각형 1:1', 1080, 1080], ['4:5 피드', 1080, 1350],
  ];
  return [
    h('div', { class: 'clip-title' }, h('span', { class: 'badge' }, '시퀀스'), '프로젝트 설정'),
    section('시퀀스',
      plainRow('이름', name),
      plainRow('너비', numInput(s.width, { min: 16, max: 7680, onCommit: (v) => cmd('setSettings', { width: v }) })),
      plainRow('높이', numInput(s.height, { min: 16, max: 4320, onCommit: (v) => cmd('setSettings', { height: v }) })),
      plainRow('프레임 레이트', numInput(s.fps, { min: 1, max: 120, onCommit: (v) => cmd('setSettings', { fps: v }) })),
      plainRow('배경색', bg),
      h('div', { class: 'presets' }, ...presets.map(([l, w, hh]) => h('button', { onclick: () => cmd('setSettings', { width: w, height: hh }) }, l)))),
    h('div', { class: 'hint' }, '클립을 선택하면 모션 · 이펙트 · 키프레임을 편집할 수 있습니다.\n\n단축키: Space 재생 · J/K/L 셔틀 · V 선택 · C 자르기 · B 리플 · N 롤 · Y 슬립 · U 슬라이드 · Ctrl+K 분할 · Del 삭제 · Shift+Del 리플 삭제 · Ctrl+C/V 복사·붙여넣기 · Ctrl+Alt+V 속성 붙여넣기 · Shift+E 사용/해제 · Ctrl+D 복제 · I/O 인·아웃 · ; 리프트 · \' 추출 · ←/→ 프레임 이동 · M 마커 · Ctrl+휠 줌'),
  ];
}

export function renderInspector() {
  const root = $('#inspector');
  if (!S.project) return;
  if (root.contains(document.activeElement) && document.activeElement.matches('input[type=text], textarea, input[type=number]')) {
    // avoid stealing focus while typing; re-render after blur
    document.activeElement.addEventListener('blur', () => setTimeout(renderInspector), { once: true });
    return;
  }
  const scroll = root.parentElement.scrollTop;
  root.innerHTML = '';
  const clip = selectedClip();
  const kids = clip ? clipInspector(clip) : S.selection.size > 1 ? [h('div', { class: 'hint' }, `${S.selection.size}개 클립 선택됨`)] : projectInspector();
  root.append(...kids);
  root.parentElement.scrollTop = scroll;
}
