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
    easeInQuad: (t) => t * t,
    easeOutQuad: (t) => 1 - (1 - t) * (1 - t),
    easeInOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
    easeInExpo: (t) => (t === 0 ? 0 : Math.pow(2, 10 * t - 10)),
    easeOutExpo: (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t)),
    backIn: (t) => 2.70158 * t * t * t - 1.70158 * t * t,
    elasticOut: (t) => (t === 0 || t === 1 ? t : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
    bounceOut: (t) => {
      const n = 7.5625, d = 2.75;
      if (t < 1 / d) return n * t * t;
      if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
      if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
      return n * (t -= 2.625 / d) * t + 0.984375;
    },
  };

  /** CSS-style cubic-bezier(x1,y1,x2,y2) easing (AE graph editor / speed graph) */
  const bezierCache = new Map();
  function cubicBezier(x1, y1, x2, y2) {
    const key = [x1, y1, x2, y2].join(',');
    if (bezierCache.has(key)) return bezierCache.get(key);
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sx = (u) => ((ax * u + bx) * u + cx) * u;
    const sy = (u) => ((ay * u + by) * u + cy) * u;
    const dx = (u) => (3 * ax * u + 2 * bx) * u + cx;
    const fn = (x) => {
      let u = x;
      for (let i = 0; i < 8; i++) {
        const e = sx(u) - x;
        if (Math.abs(e) < 1e-6) break;
        const d = dx(u);
        if (Math.abs(d) < 1e-6) break;
        u -= e / d;
      }
      if (u < 0 || u > 1) {
        let lo = 0, hi = 1;
        u = x;
        for (let i = 0; i < 30; i++) { const v = sx(u); if (v < x) lo = u; else hi = u; u = (lo + hi) / 2; }
      }
      return sy(u);
    };
    bezierCache.set(key, fn);
    return fn;
  }

  function easeFn(k) {
    if (k.bezier && k.bezier.length === 4) return cubicBezier(...k.bezier.map(Number));
    const m = /^cubic-bezier\(([^)]+)\)$/.exec(k.ease || '');
    if (m) {
      const v = m[1].split(',').map(Number);
      if (v.length === 4 && v.every(isFinite)) return cubicBezier(...v);
    }
    return EASINGS[k.ease] || EASINGS.linear;
  }

  // Properties that can be keyframed on every visual clip.
  const TRANSFORM_PROPS = {
    x: { label: '위치 X', min: -10000, max: 10000, step: 1, def: 0 },
    y: { label: '위치 Y', min: -10000, max: 10000, step: 1, def: 0 },
    scale: { label: '크기 (%)', min: 0, max: 2000, step: 1, def: 100 },
    rotation: { label: '회전 (°)', min: -3600, max: 3600, step: 1, def: 0 },
    opacity: { label: '불투명도 (%)', min: 0, max: 100, step: 1, def: 100 },
    anchorX: { label: '기준점 X', min: -10000, max: 10000, step: 1, def: 0 },
    anchorY: { label: '기준점 Y', min: -10000, max: 10000, step: 1, def: 0 },
  };

  // Other keyframeable clip properties (not in clip.transform)
  const EXTRA_PROPS = {
    volume: { label: '볼륨 (%)', min: 0, max: 400, def: 100 },
    pan: { label: '팬 (L/R)', min: -100, max: 100, def: 0 },
    reveal: { label: '표시 (%)', min: 0, max: 100, def: 100 },
    textAnim: { label: '애니메이터 진행 (%)', min: 0, max: 100, def: 100 },
    timeRemap: { label: '시간 다시 매핑 (초)', min: 0, max: 100000, def: 0 },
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
    lumetri: {
      label: 'Lumetri 색상',
      params: {
        exposure: { label: '노출', def: 0, min: -4, max: 4, step: 0.05 },
        contrast: { label: '대비', def: 0, min: -100, max: 100 },
        highlights: { label: '밝은 영역', def: 0, min: -100, max: 100 },
        shadows: { label: '어두운 영역', def: 0, min: -100, max: 100 },
        whites: { label: '흰색', def: 0, min: -100, max: 100 },
        blacks: { label: '검정', def: 0, min: -100, max: 100 },
        temperature: { label: '색온도', def: 0, min: -100, max: 100 },
        tint: { label: '색조(틴트)', def: 0, min: -100, max: 100 },
        vibrance: { label: '활기', def: 0, min: -100, max: 100 },
        saturation: { label: '채도', def: 100, min: 0, max: 200 },
      },
    },
    levels: {
      label: '레벨',
      params: {
        inBlack: { label: '입력 검정', def: 0, min: 0, max: 255 },
        inWhite: { label: '입력 흰색', def: 255, min: 0, max: 255 },
        gamma: { label: '감마', def: 1, min: 0.1, max: 5, step: 0.01 },
        outBlack: { label: '출력 검정', def: 0, min: 0, max: 255 },
        outWhite: { label: '출력 흰색', def: 255, min: 0, max: 255 },
      },
    },
    noise: {
      label: '노이즈 (그레인)',
      params: { amount: { label: '양 (%)', def: 20, min: 0, max: 100 }, mono: { label: '흑백 노이즈', def: 1, type: 'choice', options: ['컬러', '흑백'] } },
    },
    posterize: { label: '포스터화', params: { levels: { label: '단계', def: 6, min: 2, max: 32, step: 1 } } },
    mosaic: { label: '모자이크', params: { size: { label: '블록 크기 (px)', def: 24, min: 2, max: 400 } } },
    sharpen: { label: '선명하게', params: { amount: { label: '양', def: 50, min: 0, max: 300 } } },
    rgbSplit: {
      label: 'RGB 분리 (색수차)',
      params: { amount: { label: '거리 (px)', def: 8, min: 0, max: 200 }, angle: { label: '각도', def: 0, min: -360, max: 360 } },
    },
    waveWarp: {
      label: '웨이브 왜곡',
      params: {
        amplitude: { label: '진폭 (px)', def: 12, min: 0, max: 300 },
        wavelength: { label: '파장 (px)', def: 120, min: 4, max: 2000 },
        speed: { label: '속도 (주기/초)', def: 1, min: -20, max: 20, step: 0.1 },
        direction: { label: '방향', def: 0, type: 'choice', options: ['가로 물결', '세로 물결'] },
      },
    },
    mirror: { label: '미러', params: { axis: { label: '축', def: 0, type: 'choice', options: ['왼쪽 → 오른쪽', '오른쪽 → 왼쪽', '위 → 아래', '아래 → 위'] } } },
    gradientRamp: {
      label: '그레이디언트 오버레이',
      params: {
        colorA: { label: '시작 색', def: '#000000', type: 'color' },
        colorB: { label: '끝 색', def: '#ffffff', type: 'color' },
        angle: { label: '각도', def: 90, min: -360, max: 360 },
        opacity: { label: '불투명도 (%)', def: 50, min: 0, max: 100 },
        blend: { label: '혼합', def: 0, type: 'choice', options: ['보통', '곱하기', '스크린', '오버레이', '소프트 라이트'] },
      },
    },
    fill: { label: '칠 (단색)', params: { color: { label: '색상', def: '#ff0000', type: 'color' }, opacity: { label: '불투명도 (%)', def: 100, min: 0, max: 100 } } },
    lut: {
      label: 'LUT (.cube)',
      params: {
        file: { label: 'LUT 파일', def: '', type: 'file' },
        intensity: { label: '강도 (%)', def: 100, min: 0, max: 100 },
      },
    },
  };

  const TEXT_ANIMATORS = {
    none: '없음',
    fade: '글자별 페이드',
    slideUp: '글자별 아래에서 올라오기',
    slideDown: '글자별 위에서 내려오기',
    scale: '글자별 커지며 등장',
    rotate: '글자별 회전하며 등장',
    blur: '글자별 블러 걷히기',
    tracking: '자간 좁혀지며 등장',
  };

  const MATTES = ['none', 'alpha', 'alphaInverted', 'luma', 'lumaInverted'];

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
    textCascade: '글자별 등장 (텍스트)',
    bounceIn: '바운스 등장',
    elasticIn: '탄성 줌 등장',
    wiggle: '흔들림 (wiggle 표현식)',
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
        if ((typeof a.v !== 'number' || typeof b.v !== 'number') && !(Array.isArray(a.v) && Array.isArray(b.v))) return a.v;
        if (a.ease === 'hold') return a.v;
        if (Array.isArray(a.v) && Array.isArray(b.v)) {
          const p = easeFn(a)((t - a.t) / (b.t - a.t || 1));
          return a.v.map((x, i) => x + ((b.v[i] ?? x) - x) * p);
        }
        const ease = easeFn(a);
        const p = ease((t - a.t) / (b.t - a.t || 1));
        return a.v + (b.v - a.v) * p;
      }
    }
    return last.v;
  }

  /** Get the value of a (possibly keyframed / expression-driven) property on a clip at clip-local time lt. */
  function propValue(clip, key, lt) {
    const base = baseValue(clip, key, lt);
    const ex = clip.expressions && clip.expressions[key];
    if (!ex) return base;
    try {
      const v = evalExpression(ex, { clip, key, time: lt, value: base });
      return typeof v === 'number' && !isFinite(v) ? base : v;
    } catch (_) {
      return base;
    }
  }

  function baseValue(clip, key, lt) {
    const kv = evalKeyframes(clip.keyframes && clip.keyframes[key], lt);
    if (kv !== undefined) return kv;
    if (key in TRANSFORM_PROPS) {
      const v = clip.transform && clip.transform[key];
      return v === undefined ? TRANSFORM_PROPS[key].def : v;
    }
    if (key === 'volume') return clip.volume === undefined ? 100 : clip.volume;
    if (key === 'reveal') return clip.text && clip.text.reveal !== undefined ? clip.text.reveal : 100;
    if (key === 'pan') return clip.pan === undefined ? 0 : clip.pan;
    if (key === 'textAnim') return clip.text && clip.text.animator && clip.text.animator.progress !== undefined ? clip.text.animator.progress : 100;
    if (key === 'timeRemap') return undefined;
    const mk = /^mask\.([^.]+)\.(.+)$/.exec(key);
    if (mk) {
      const m = (clip.masks || []).find((x) => x.id === mk[1]);
      return m ? m[mk[2]] : undefined;
    }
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

  // ---------------------------------------------------------------- expressions
  // A small, safe expression language (no eval): numbers, + - * / % ^, comparisons, && || !, ?:, arrays [a,b],
  // variables time/value/fps/inPoint/outPoint/index, and functions like AE's wiggle(), loopOut(), linear(), ease().
  const exprCache = new Map();
  function tokenize(src) {
    const toks = [];
    const re = /\s*(?:(\d+\.?\d*(?:e[-+]?\d+)?|\.\d+)|([A-Za-z_][\w.]*)|("[^"]*"|'[^']*')|(\*\*|==|!=|<=|>=|&&|\|\||[-+*/%^(),?:<>!\[\]]))/gy;
    let m;
    re.lastIndex = 0;
    while (re.lastIndex < src.length) {
      const at = re.lastIndex;
      m = re.exec(src);
      if (!m) {
        if (/^\s*$/.test(src.slice(at))) break;
        throw new Error(`표현식 오류: '${src.slice(at, at + 8)}' 근처`);
      }
      if (m[1] !== undefined) toks.push({ t: 'n', v: parseFloat(m[1]) });
      else if (m[2] !== undefined) toks.push({ t: 'id', v: m[2] });
      else if (m[3] !== undefined) toks.push({ t: 's', v: m[3].slice(1, -1) });
      else if (m[4] !== undefined) toks.push({ t: 'op', v: m[4] });
    }
    return toks;
  }
  function parseExpr(src) {
    const toks = tokenize(String(src).replace(/;\s*$/, ''));
    let i = 0;
    const peek = () => toks[i];
    const take = (v) => {
      const t = toks[i];
      if (v !== undefined && (!t || t.v !== v)) throw new Error(`표현식 오류: '${v}'가 필요합니다`);
      i++;
      return t;
    };
    const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;
    const BIN = [['||'], ['&&'], ['==', '!='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%'], ['^', '**']];
    function ternary() {
      const c = binary(0);
      if (isOp('?')) {
        take('?');
        const a = ternary();
        take(':');
        const b = ternary();
        return { k: '?', c, a, b };
      }
      return c;
    }
    function binary(level) {
      if (level >= BIN.length) return unary();
      let left = binary(level + 1);
      while (peek() && peek().t === 'op' && BIN[level].includes(peek().v)) {
        const op = take().v;
        const right = level === BIN.length - 1 ? binary(level) : binary(level + 1);
        left = { k: 'b', op: op === '**' ? '^' : op, a: left, b: right };
      }
      return left;
    }
    function unary() {
      if (isOp('-')) { take(); return { k: 'u', op: '-', a: unary() }; }
      if (isOp('+')) { take(); return unary(); }
      if (isOp('!')) { take(); return { k: 'u', op: '!', a: unary() }; }
      return postfix(primary());
    }
    function postfix(node) {
      while (isOp('[')) {
        take('[');
        const idx = ternary();
        take(']');
        node = { k: 'idx', a: node, i: idx };
      }
      return node;
    }
    function primary() {
      const t = take();
      if (!t) throw new Error('표현식이 비어 있거나 끝이 잘렸습니다');
      if (t.t === 'n') return { k: 'n', v: t.v };
      if (t.t === 's') return { k: 's', v: t.v };
      if (t.t === 'op' && t.v === '(') { const e = ternary(); take(')'); return e; }
      if (t.t === 'op' && t.v === '[') {
        const items = [];
        if (!isOp(']')) { items.push(ternary()); while (isOp(',')) { take(','); items.push(ternary()); } }
        take(']');
        return { k: 'arr', items };
      }
      if (t.t === 'id') {
        const name = t.v.replace(/^Math\./, '');
        if (isOp('(')) {
          take('(');
          const args = [];
          if (!isOp(')')) { args.push(ternary()); while (isOp(',')) { take(','); args.push(ternary()); } }
          take(')');
          return { k: 'call', name, args };
        }
        return { k: 'var', name };
      }
      throw new Error(`표현식 오류: 예상하지 못한 '${t.v}'`);
    }
    const ast = ternary();
    if (i < toks.length) throw new Error(`표현식 오류: '${toks[i].v}' 이후를 해석할 수 없습니다`);
    return ast;
  }

  // deterministic smooth noise for wiggle()
  function hash(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }
  function noise1(x, seed) {
    const i = Math.floor(x), f = x - i;
    const u = f * f * (3 - 2 * f);
    const a = hash(i + seed * 1013.0) * 2 - 1, b = hash(i + 1 + seed * 1013.0) * 2 - 1;
    return a + (b - a) * u;
  }
  function seedOf(str) {
    let h = 0;
    for (let k = 0; k < str.length; k++) h = (h * 31 + str.charCodeAt(k)) % 100003;
    return h;
  }
  const vec = (f) => (a, b) => (Array.isArray(a) || Array.isArray(b)
    ? (Array.isArray(a) ? a : [a, a]).map((x, k) => f(x, Array.isArray(b) ? b[k] : b))
    : f(a, b));
  const OPS = {
    '+': vec((a, b) => a + b), '-': vec((a, b) => a - b), '*': vec((a, b) => a * b), '/': vec((a, b) => a / b),
    '%': vec((a, b) => a % b), '^': (a, b) => Math.pow(a, b),
    '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b,
    '==': (a, b) => a === b, '!=': (a, b) => a !== b,
  };

  function evalExpression(src, ctx) {
    let ast = exprCache.get(src);
    if (!ast) {
      ast = parseExpr(src);
      exprCache.set(src, ast);
    }
    const { clip, key, time } = ctx;
    const seed = seedOf((clip.id || '') + key);
    const vars = {
      time, t: time, value: ctx.value, PI: Math.PI, E: Math.E,
      inPoint: 0, outPoint: clip.duration || 0, duration: clip.duration || 0, fps: ctx.fps || 30,
    };
    const kfs = (clip.keyframes && clip.keyframes[key]) || [];
    const valueAt = (tt) => baseValue(clip, key, tt);
    const fns = {
      sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2,
      abs: Math.abs, min: Math.min, max: Math.max, floor: Math.floor, ceil: Math.ceil, round: Math.round,
      sqrt: Math.sqrt, pow: Math.pow, exp: Math.exp, log: Math.log, sign: Math.sign,
      clamp: (v, a, b) => Math.min(Math.max(v, Math.min(a, b)), Math.max(a, b)),
      degreesToRadians: (d) => (d * Math.PI) / 180,
      radiansToDegrees: (r) => (r * 180) / Math.PI,
      random: (a, b) => {
        const r = hash(Math.floor(time * 1000) + seed);
        if (a === undefined) return r;
        if (b === undefined) return r * a;
        return a + r * (b - a);
      },
      noise: (x) => noise1(x, seed),
      wiggle: (freq, amp, octaves = 1, ampMult = 0.5, tt = time) => {
        const w = (s) => {
          let sum = 0, a = 1, f = 1, norm = 0;
          for (let o = 0; o < Math.max(1, Math.round(octaves)); o++) {
            sum += noise1(tt * freq * f, seed + s * 17 + o * 7) * a;
            norm += a;
            a *= ampMult;
            f *= 2;
          }
          return (sum / norm) * amp;
        };
        const v = ctx.value;
        return Array.isArray(v) ? v.map((x, k) => x + w(k)) : v + w(0);
      },
      linear: (tt, t1, t2, v1, v2) => {
        if (v1 === undefined) { v1 = t1; v2 = t2; t1 = 0; t2 = 1; }
        const p = Math.max(0, Math.min(1, (tt - t1) / (t2 - t1 || 1)));
        return v1 + (v2 - v1) * p;
      },
      ease: (tt, t1, t2, v1, v2) => {
        const p = Math.max(0, Math.min(1, (tt - t1) / (t2 - t1 || 1)));
        return v1 + (v2 - v1) * EASINGS.easeInOut(p);
      },
      easeIn: (tt, t1, t2, v1, v2) => v1 + (v2 - v1) * EASINGS.easeIn(Math.max(0, Math.min(1, (tt - t1) / (t2 - t1 || 1)))),
      easeOut: (tt, t1, t2, v1, v2) => v1 + (v2 - v1) * EASINGS.easeOut(Math.max(0, Math.min(1, (tt - t1) / (t2 - t1 || 1)))),
      valueAtTime: (tt) => valueAt(tt),
      loopOut: (type = 'cycle') => {
        if (kfs.length < 2) return ctx.value;
        const a = kfs[0].t, b = kfs[kfs.length - 1].t, span = b - a;
        if (time <= b || span <= 0) return ctx.value;
        const n = Math.floor((time - a) / span), r = (time - a) % span;
        if (type === 'pingpong') return valueAt(n % 2 ? b - r : a + r);
        if (type === 'continue') {
          const v1 = valueAt(b), v0 = valueAt(b - 1 / 30);
          return v1 + ((v1 - v0) * 30) * (time - b);
        }
        if (type === 'offset') return valueAt(a + r) + (valueAt(b) - valueAt(a)) * n;
        return valueAt(a + r);
      },
      loopIn: (type = 'cycle') => {
        if (kfs.length < 2) return ctx.value;
        const a = kfs[0].t, b = kfs[kfs.length - 1].t, span = b - a;
        if (time >= a || span <= 0) return ctx.value;
        const r = ((((a - time) % span) + span) % span);
        return type === 'pingpong' ? valueAt(a + r) : valueAt(b - r);
      },
      length: (v) => (Array.isArray(v) ? Math.hypot(...v) : Math.abs(v)),
    };
    const ev = (n) => {
      switch (n.k) {
        case 'n': case 's': return n.v;
        case 'var':
          if (n.name in vars) return vars[n.name];
          throw new Error(`알 수 없는 변수: ${n.name}`);
        case 'arr': return n.items.map(ev);
        case 'idx': { const a = ev(n.a); return Array.isArray(a) ? a[ev(n.i)] : undefined; }
        case 'u': return n.op === '-' ? OPS['*'](ev(n.a), -1) : !ev(n.a);
        case 'b':
          if (n.op === '&&') return ev(n.a) && ev(n.b);
          if (n.op === '||') return ev(n.a) || ev(n.b);
          return OPS[n.op](ev(n.a), ev(n.b));
        case '?': return ev(n.c) ? ev(n.a) : ev(n.b);
        case 'call': {
          const f = fns[n.name];
          if (!f) throw new Error(`알 수 없는 함수: ${n.name}`);
          return f(...n.args.map(ev));
        }
      }
      throw new Error('표현식 오류');
    };
    const out = ev(ast);
    return typeof out === 'boolean' ? (out ? 1 : 0) : out;
  }

  /** Throws a readable error if the expression cannot be parsed / evaluated. */
  function checkExpression(src) {
    const v = evalExpression(src, { clip: { id: 'x', duration: 5, keyframes: {} }, key: 'x', time: 1, value: 0 });
    if (typeof v !== 'number' && !Array.isArray(v)) throw new Error('표현식 결과가 숫자가 아닙니다');
    return true;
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

  return {
    EASINGS, TRANSFORM_PROPS, EXTRA_PROPS, EFFECTS, BLEND_MODES, TRANSITIONS, PRESETS, TEXT_ANIMATORS, MATTES,
    evalKeyframes, propValue, baseValue, sortKeys, hexToRgb, formatTime, cubicBezier, evalExpression, checkExpression,
  };
});
