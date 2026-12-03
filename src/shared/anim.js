/*
 * Shared animation / effect definitions.
 * Loaded both in the main process (require) and in the renderer (classic <script>, exposes window.CFAnim).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CFAnim = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const EASINGS = {
    linear: (t) => t,
    easeIn: (t) => t * t * t,
    easeOut: (t) => 1 - Math.pow(1 - t, 3),
    easeInOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    backOut: (t) => {
      const c1 = 1.70158, c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    },
    hold: () => 0,
  };

  // Properties that can be keyframed on every visual clip.
  const TRANSFORM_PROPS = {
    x: { label: '위치 X', min: -10000, max: 10000, step: 1, def: 0 },
    y: { label: '위치 Y', min: -10000, max: 10000, step: 1, def: 0 },
    scale: { label: '크기 (%)', min: 0, max: 2000, step: 1, def: 100 },
    rotation: { label: '회전 (°)', min: -3600, max: 3600, step: 1, def: 0 },
    opacity: { label: '불투명도 (%)', min: 0, max: 100, step: 1, def: 100 },
  };

  const EFFECTS = {
    brightness: { label: '밝기', params: { amount: { label: '양 (%)', def: 100, min: 0, max: 300 } } },
    contrast: { label: '대비', params: { amount: { label: '양 (%)', def: 100, min: 0, max: 300 } } },
    saturation: { label: '채도', params: { amount: { label: '양 (%)', def: 100, min: 0, max: 300 } } },
    hue: { label: '색조 회전', params: { degrees: { label: '각도', def: 0, min: -360, max: 360 } } },
    blur: { label: '가우시안 블러', params: { radius: { label: '반경 (px)', def: 8, min: 0, max: 200 } } },
    grayscale: { label: '흑백', params: { amount: { label: '양 (%)', def: 100, min: 0, max: 100 } } },
    sepia: { label: '세피아', params: { amount: { label: '양 (%)', def: 100, min: 0, max: 100 } } },
    invert: { label: '반전', params: { amount: { label: '양 (%)', def: 100, min: 0, max: 100 } } },
    tint: {
      label: '색상 틴트',
      params: { color: { label: '색상', def: '#ff8800', type: 'color' }, amount: { label: '양 (%)', def: 30, min: 0, max: 100 } },
    },
    dropShadow: {
      label: '그림자',
      params: {
        color: { label: '색상', def: '#000000', type: 'color' },
        blur: { label: '흐림', def: 20, min: 0, max: 200 },
        offsetX: { label: '오프셋 X', def: 8, min: -500, max: 500 },
        offsetY: { label: '오프셋 Y', def: 8, min: -500, max: 500 },
        opacity: { label: '불투명도 (%)', def: 70, min: 0, max: 100 },
      },
    },
    glow: {
      label: '글로우',
      params: {
        color: { label: '색상', def: '#ffffff', type: 'color' },
        radius: { label: '반경', def: 25, min: 0, max: 200 },
        intensity: { label: '강도', def: 2, min: 1, max: 6, step: 1 },
      },
    },
    vignette: {
      label: '비네팅',
      params: { amount: { label: '양 (%)', def: 50, min: 0, max: 100 }, size: { label: '크기 (%)', def: 60, min: 0, max: 100 } },
    },
    crop: {
      label: '자르기',
      params: {
        left: { label: '왼쪽 (%)', def: 0, min: 0, max: 100 },
        right: { label: '오른쪽 (%)', def: 0, min: 0, max: 100 },
        top: { label: '위 (%)', def: 0, min: 0, max: 100 },
        bottom: { label: '아래 (%)', def: 0, min: 0, max: 100 },
      },
    },
    chromaKey: {
      label: '크로마 키',
      params: {
        color: { label: '키 색상', def: '#00ff00', type: 'color' },
        tolerance: { label: '허용치', def: 40, min: 0, max: 100 },
        softness: { label: '부드러움', def: 10, min: 0, max: 100 },
      },
    },
    lut: {
      label: 'LUT (.cube)',
      params: {
        file: { label: 'LUT 파일', def: '', type: 'file' },
        intensity: { label: '강도 (%)', def: 100, min: 0, max: 100 },
      },
    },
  };

  const BLEND_MODES = [
    'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn',
    'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
  ];

  const TRANSITIONS = ['none', 'fade', 'slideLeft', 'slideRight', 'slideUp', 'slideDown', 'zoom', 'wipe'];

  const PRESETS = {
    fadeIn: '페이드 인 (0.5초)',
    fadeOut: '페이드 아웃 (0.5초)',
    fadeInOut: '페이드 인/아웃',
    zoomIn: '천천히 줌 인 (켄 번즈)',
    zoomOut: '천천히 줌 아웃',
    kenBurns: '켄 번즈 (줌+패닝)',
    slideInLeft: '왼쪽에서 슬라이드 인',
    slideInRight: '오른쪽에서 슬라이드 인',
    slideInUp: '아래에서 올라오기',
    popIn: '팝 인 (튀어나오기)',
    spinIn: '회전하며 등장',
    shake: '흔들기',
    typewriter: '타자기 (텍스트)',
  };

  function sortKeys(kfs) {
    return kfs.slice().sort((a, b) => a.t - b.t);
  }

  /** Evaluate keyframes at local time t. Returns undefined when there are no keyframes. */
  function evalKeyframes(kfs, t) {
    if (!kfs || kfs.length === 0) return undefined;
    if (kfs.length === 1) return kfs[0].v;
    if (t <= kfs[0].t) return kfs[0].v;
    const last = kfs[kfs.length - 1];
    if (t >= last.t) return last.v;
    for (let i = 0; i < kfs.length - 1; i++) {
      const a = kfs[i], b = kfs[i + 1];
      if (t >= a.t && t < b.t) {
        if (typeof a.v !== 'number' || typeof b.v !== 'number') return a.v;
        const ease = EASINGS[a.ease] || EASINGS.linear;
        if (a.ease === 'hold') return a.v;
        const p = ease((t - a.t) / (b.t - a.t || 1));
        return a.v + (b.v - a.v) * p;
      }
    }
    return last.v;
  }

  /** Get the value of a (possibly keyframed) property on a clip at clip-local time lt. */
  function propValue(clip, key, lt) {
    const kv = evalKeyframes(clip.keyframes && clip.keyframes[key], lt);
    if (kv !== undefined) return kv;
    if (key in TRANSFORM_PROPS) {
      const v = clip.transform && clip.transform[key];
      return v === undefined ? TRANSFORM_PROPS[key].def : v;
    }
    if (key === 'volume') return clip.volume === undefined ? 100 : clip.volume;
    if (key === 'reveal') return clip.text && clip.text.reveal !== undefined ? clip.text.reveal : 100;
    const m = /^fx\.([^.]+)\.(.+)$/.exec(key);
    if (m) {
      const fx = (clip.effects || []).find((e) => e.id === m[1]);
      if (fx) {
        const v = fx.params[m[2]];
        if (v !== undefined) return v;
        if (fx.type === 'ofx') return fx.defaults ? fx.defaults[m[2]] : undefined;
        const def = EFFECTS[fx.type] && EFFECTS[fx.type].params[m[2]];
        return def ? def.def : undefined;
      }
    }
    return undefined;
  }

  function hexToRgb(hex) {
    const h = String(hex || '#000').replace('#', '');
    const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0');
    return [parseInt(f.slice(0, 2), 16), parseInt(f.slice(2, 4), 16), parseInt(f.slice(4, 6), 16)];
  }

  function formatTime(sec, fps) {
    fps = fps || 30;
    if (!isFinite(sec) || sec < 0) sec = 0;
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const f = Math.floor((sec - Math.floor(sec)) * fps + 1e-6);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(h)}:${p(m)}:${p(s)}:${p(f)}`;
  }

  return { EASINGS, TRANSFORM_PROPS, EFFECTS, BLEND_MODES, TRANSITIONS, PRESETS, evalKeyframes, propValue, sortKeys, hexToRgb, formatTime };
});
