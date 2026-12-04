// Compositor: draws one frame of the project on a 2D canvas.
// Used for the live preview, for Claude's renderFrame and for export, so all three look identical.
import { getLut, applyLut, LottieSource, preloadLuts, ofxExact } from './plugins.js';
const A = window.CFAnim;

export class MediaPool {
  constructor(base, token) {
    this.base = base;
    this.token = token;
    this.videos = new Map(); // key -> HTMLVideoElement
    this.images = new Map(); // mediaId -> HTMLImageElement
    this.lotties = new Map(); // key -> LottieSource
    this.onUpdate = null;
  }
  url(mediaId) {
    return `${this.base}/media/${encodeURIComponent(mediaId)}?token=${this.token}`;
  }
  cacheUrl(name) {
    return name ? `${this.base}/cache?f=${encodeURIComponent(name)}&token=${this.token}` : '';
  }
  video(key, media) {
    let v = this.videos.get(key);
    if (v && v.dataset.mediaId === media.id) return v;
    v = document.createElement('video');
    v.crossOrigin = 'anonymous';
    v.preload = 'auto';
    v.playsInline = true;
    v.dataset.mediaId = media.id;
    v.src = this.url(media.id);
    v.addEventListener('seeked', () => this.onUpdate && this.onUpdate());
    v.addEventListener('loadeddata', () => this.onUpdate && this.onUpdate());
    this.videos.set(key, v);
    return v;
  }
  image(media) {
    let img = this.images.get(media.id);
    if (img) return img;
    img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = this.url(media.id);
    img.onload = () => this.onUpdate && this.onUpdate();
    this.images.set(media.id, img);
    return img;
  }
  lottie(key, media) {
    let l = this.lotties.get(key);
    if (l && l.media.id === media.id) return l;
    l = new LottieSource(this.url(media.id), media);
    this.lotties.set(key, l);
    return l;
  }
  /** Pause + forget elements for clips no longer present */
  gc(liveKeys) {
    for (const [k, l] of this.lotties) {
      if (!liveKeys.has(k)) {
        if (l.anim) l.anim.destroy();
        this.lotties.delete(k);
      }
    }
    for (const [k, v] of this.videos) {
      if (!liveKeys.has(k)) {
        v.pause();
        v.removeAttribute('src');
        v.load();
        this.videos.delete(k);
      }
    }
  }
}

export function visualClipsAt(project, t) {
  const order = project.tracks.filter((tr) => tr.kind === 'video' && !tr.hidden).map((tr) => tr.id);
  return project.clips
    .filter((c) => order.includes(c.trackId) && t >= c.start - 1e-6 && t < c.start + c.duration - 1e-6)
    .filter((c) => !c.disabled && c.type !== 'null')
    .filter((c) => {
      if (c.type !== 'media') return true;
      const m = project.media.find((m) => m.id === c.mediaId);
      return m && m.type !== 'audio';
    })
    .sort((a, b) => order.indexOf(a.trackId) - order.indexOf(b.trackId));
}

export function mediaOf(project, clip) {
  return clip.mediaId ? project.media.find((m) => m.id === clip.mediaId) : null;
}

/** Source time (seconds in media) for a clip at timeline time t */
export function sourceTime(clip, t) {
  if (clip.keyframes && clip.keyframes.timeRemap && clip.keyframes.timeRemap.length) {
    return Math.max(0, A.propValue(clip, 'timeRemap', t - clip.start));
  }
  return clip.in + (t - clip.start) * (clip.speed || 1);
}

export const isRemapped = (clip) => !!(clip.keyframes && clip.keyframes.timeRemap && clip.keyframes.timeRemap.length);

function easeOut(p) {
  return 1 - Math.pow(1 - p, 3);
}

function hexA(hex, a) {
  const [r, g, b] = A.hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

function contentSize(clip, media, W, H, ctx) {
  if (clip.type === 'media') {
    const sw = media.width || W, sh = media.height || H;
    const k = Math.min(W / sw, H / sh);
    return { w: sw * k, h: sh * k };
  }
  if (clip.type === 'shape') return { w: clip.shape.width, h: clip.shape.height };
  if (clip.type === 'adjustment') return { w: W, h: H };
  const m = measureText(ctx, clip.text);
  return { w: m.boxW, h: m.boxH };
}

function textFont(t) {
  return `${t.italic ? 'italic ' : ''}${t.weight || 400} ${t.size}px ${t.font}`;
}

function measureText(ctx, t) {
  ctx.save();
  ctx.font = textFont(t);
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${t.letterSpacing || 0}px`;
  const lines = String(t.content).split('\n');
  const widths = lines.map((l) => ctx.measureText(l).width);
  ctx.restore();
  const lh = t.size * (t.lineHeight || 1.2);
  const pad = t.bgColor ? t.bgPadding || 0 : 0;
  const textW = Math.max(1, ...widths);
  const textH = lh * lines.length;
  return { lines, widths, lh, pad, textW, textH, boxW: textW + pad * 2 + (t.strokeWidth || 0) * 2, boxH: textH + pad * 2 + (t.strokeWidth || 0) * 2 };
}

function drawText(ctx, clip, lt) {
  const t = clip.text;
  const m = measureText(ctx, t);
  const reveal = Math.max(0, Math.min(100, A.propValue(clip, 'reveal', lt)));
  const totalChars = m.lines.reduce((s, l) => s + [...l].length, 0);
  let remaining = Math.round((totalChars * reveal) / 100);
  if (t.bgColor) {
    ctx.fillStyle = t.bgColor;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(-m.boxW / 2, -m.boxH / 2, m.boxW, m.boxH, Math.min(t.bgRadius ?? 12, m.boxH / 2));
    else ctx.rect(-m.boxW / 2, -m.boxH / 2, m.boxW, m.boxH);
    ctx.fill();
  }
  ctx.font = textFont(t);
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${t.letterSpacing || 0}px`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  const top = -m.textH / 2;
  const an = t.animator;
  if (an && an.type && an.type !== 'none') return drawTextAnimated(ctx, clip, t, m, lt, remaining, top);
  m.lines.forEach((line, i) => {
    const chars = [...line];
    const shown = chars.slice(0, Math.max(0, remaining)).join('');
    remaining -= chars.length;
    if (!shown) return;
    let x;
    if (t.align === 'left') x = -m.textW / 2;
    else if (t.align === 'right') x = m.textW / 2 - m.widths[i];
    else x = -m.widths[i] / 2;
    const y = top + m.lh * (i + 0.5);
    if (t.strokeWidth > 0) {
      ctx.strokeStyle = t.strokeColor || '#000';
      ctx.lineWidth = t.strokeWidth * 2;
      ctx.strokeText(shown, x, y);
    }
    ctx.fillStyle = t.color || '#fff';
    ctx.fillText(shown, x, y);
  });
}

/** After Effects style text animator: each character animates in with a staggered offset. */
function drawTextAnimated(ctx, clip, t, m, lt, remaining, top) {
  const an = t.animator;
  const P = Math.max(0, Math.min(1, A.propValue(clip, 'textAnim', lt) / 100));
  const chars = [];
  m.lines.forEach((line, li) => {
    let x;
    if (t.align === 'left') x = -m.textW / 2;
    else if (t.align === 'right') x = m.textW / 2 - m.widths[li];
    else x = -m.widths[li] / 2;
    const y = top + m.lh * (li + 0.5);
    let prefix = '';
    for (const ch of [...line]) {
      const cx = x + ctx.measureText(prefix).width + (('letterSpacing' in ctx) ? 0 : 0);
      prefix += ch;
      chars.push({ ch, x: cx, w: ctx.measureText(ch).width, y });
    }
  });
  const n = chars.length;
  const spread = Math.max(0, Math.min(100, an.spread ?? 30)) / 100;
  const win = Math.max(0.04, 1 - spread * 0.96);
  chars.forEach((c, i) => {
    if (i >= remaining) return;
    if (!c.ch.trim()) return;
    const st = n > 1 ? (i / (n - 1)) * (1 - win) : 0;
    const p = Math.max(0, Math.min(1, (P - st) / win));
    if (p <= 0) return;
    const e = A.EASINGS.easeOut(p);
    ctx.save();
    ctx.globalAlpha *= an.type === 'scale' || an.type === 'rotate' ? Math.min(1, p * 2) : p;
    let ox = 0, oy = 0;
    const size = t.size;
    if (an.type === 'slideUp') oy = (1 - e) * size * 0.7;
    if (an.type === 'slideDown') oy = -(1 - e) * size * 0.7;
    if (an.type === 'tracking') ox = (1 - e) * size * 0.6 * (i - (n - 1) / 2);
    ctx.translate(c.x + c.w / 2 + ox, c.y + oy);
    if (an.type === 'scale') { const k = A.EASINGS.backOut(p); ctx.scale(k, k); }
    if (an.type === 'rotate') ctx.rotate(((1 - e) * -90 * Math.PI) / 180);
    if (an.type === 'blur' && p < 1) ctx.filter = `blur(${((1 - p) * size) / 8}px)`;
    if (t.strokeWidth > 0) {
      ctx.strokeStyle = t.strokeColor || '#000';
      ctx.lineWidth = t.strokeWidth * 2;
      ctx.strokeText(c.ch, -c.w / 2, 0);
    }
    ctx.fillStyle = t.color || '#fff';
    ctx.fillText(c.ch, -c.w / 2, 0);
    ctx.restore();
  });
}

function shapePath(ctx, s) {
  ctx.beginPath();
  if (s.kind === 'polygon' || s.kind === 'star') {
    const n = Math.max(3, Math.round(s.points || 5));
    const rx = s.width / 2, ry = s.height / 2;
    const inner = s.kind === 'star' ? Math.max(0.05, Math.min(1, (s.innerRatio ?? 45) / 100)) : 1;
    const steps = s.kind === 'star' ? n * 2 : n;
    for (let i = 0; i < steps; i++) {
      const a = -Math.PI / 2 + (i * Math.PI * 2) / steps;
      const r = s.kind === 'star' && i % 2 ? inner : 1;
      const px = Math.cos(a) * rx * r, py = Math.sin(a) * ry * r;
      i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
    ctx.closePath();
  } else if (s.kind === 'ellipse') ctx.ellipse(0, 0, s.width / 2, s.height / 2, 0, 0, Math.PI * 2);
  else if (ctx.roundRect) ctx.roundRect(-s.width / 2, -s.height / 2, s.width, s.height, Math.min(s.radius || 0, s.width / 2, s.height / 2));
  else ctx.rect(-s.width / 2, -s.height / 2, s.width, s.height);
}

function shapeFill(ctx, s) {
  if (s.fillType === 'linear' || s.fillType === 'radial') {
    let g;
    if (s.fillType === 'radial') g = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(s.width, s.height) / 2);
    else {
      const a = ((s.gradientAngle ?? 90) * Math.PI) / 180;
      const dx = (Math.cos(a) * s.width) / 2, dy = (Math.sin(a) * s.height) / 2;
      g = ctx.createLinearGradient(-dx, -dy, dx, dy);
    }
    g.addColorStop(0, s.fill || '#000');
    g.addColorStop(1, s.fill2 || '#fff');
    return g;
  }
  return s.fill;
}

function drawShape(ctx, clip) {
  const s = clip.shape;
  shapePath(ctx, s);
  if (s.fill) {
    ctx.fillStyle = shapeFill(ctx, s);
    ctx.fill();
  }
  if (s.strokeWidth > 0) {
    ctx.strokeStyle = s.strokeColor || '#fff';
    ctx.lineWidth = s.strokeWidth;
    ctx.stroke();
  }
}

function fxVal(clip, fx, param, lt) {
  const v = A.propValue(clip, `fx.${fx.id}.${param}`, lt);
  return v === undefined ? A.EFFECTS[fx.type].params[param].def : v;
}

function buildFilter(clip, lt, scale) {
  const parts = [];
  for (const fx of clip.effects || []) {
    if (!fx.enabled) continue;
    const v = (p) => fxVal(clip, fx, p, lt);
    switch (fx.type) {
      case 'brightness': parts.push(`brightness(${v('amount')}%)`); break;
      case 'contrast': parts.push(`contrast(${v('amount')}%)`); break;
      case 'saturation': parts.push(`saturate(${v('amount')}%)`); break;
      case 'hue': parts.push(`hue-rotate(${v('degrees')}deg)`); break;
      case 'blur': if (v('radius') > 0) parts.push(`blur(${v('radius') * scale}px)`); break;
      case 'grayscale': parts.push(`grayscale(${v('amount')}%)`); break;
      case 'sepia': parts.push(`sepia(${v('amount')}%)`); break;
      case 'invert': parts.push(`invert(${v('amount')}%)`); break;
      case 'dropShadow':
        parts.push(`drop-shadow(${v('offsetX') * scale}px ${v('offsetY') * scale}px ${v('blur') * scale}px ${hexA(v('color'), v('opacity') / 100)})`);
        break;
      case 'glow': {
        const n = Math.max(1, Math.min(6, Math.round(v('intensity'))));
        for (let i = 0; i < n; i++) parts.push(`drop-shadow(0 0 ${(v('radius') * scale) / (i + 1)}px ${v('color')})`);
        break;
      }
    }
  }
  return parts.length ? parts.join(' ') : 'none';
}

const LAYER_FX = new Set(['chromaKey', 'tint', 'vignette', 'lut', 'lumetri', 'levels', 'noise', 'posterize', 'mosaic', 'sharpen', 'rgbSplit', 'waveWarp', 'mirror', 'gradientRamp', 'fill']);
const GRAD_BLEND = ['source-over', 'multiply', 'screen', 'overlay', 'soft-light'];

function layerCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/** Pixel / canvas effects that need the layer rendered on its own. `k` = layer px per content px. */
function applyLayerEffects(lc, clip, lt, k, fps) {
  const g = lc.getContext('2d', { willReadFrequently: true });
  const W = lc.width, H = lc.height;
  const pixels = (fn) => {
    const img = g.getImageData(0, 0, W, H);
    fn(img.data, img);
    g.putImageData(img, 0, 0);
  };
  for (const fx of clip.effects || []) {
    if (!fx.enabled || !LAYER_FX.has(fx.type)) continue;
    const v = (p) => fxVal(clip, fx, p, lt);
    switch (fx.type) {
      case 'lut': {
        const L = getLut(v('file'));
        const amt = Math.max(0, Math.min(1, v('intensity') / 100));
        if (L && amt > 0) pixels((d) => applyLut(d, L, amt));
        break;
      }
      case 'chromaKey': {
        const [kr, kg, kb] = A.hexToRgb(v('color'));
        const tol = (v('tolerance') / 100) * 442;
        const soft = Math.max(1, (v('softness') / 100) * 442);
        pixels((d) => {
          for (let i = 0; i < d.length; i += 4) {
            const dr = d[i] - kr, dg = d[i + 1] - kg, db = d[i + 2] - kb;
            const dist = Math.sqrt(dr * dr + dg * dg + db * db);
            if (dist < tol) d[i + 3] = 0;
            else if (dist < tol + soft) d[i + 3] = d[i + 3] * ((dist - tol) / soft);
          }
        });
        break;
      }
      case 'tint':
      case 'fill': {
        g.save();
        g.globalCompositeOperation = 'source-atop';
        g.globalAlpha = (fx.type === 'tint' ? v('amount') : v('opacity')) / 100;
        g.fillStyle = v('color');
        g.fillRect(0, 0, W, H);
        g.restore();
        break;
      }
      case 'vignette': {
        g.save();
        g.globalCompositeOperation = 'source-atop';
        const cx = W / 2, cy = H / 2;
        const r = Math.hypot(cx, cy);
        const grad = g.createRadialGradient(cx, cy, r * (v('size') / 100) * 0.9, cx, cy, r);
        grad.addColorStop(0, 'rgba(0,0,0,0)');
        grad.addColorStop(1, `rgba(0,0,0,${v('amount') / 100})`);
        g.fillStyle = grad;
        g.fillRect(0, 0, W, H);
        g.restore();
        break;
      }
      case 'lumetri': {
        const ex = Math.pow(2, v('exposure')), con = 1 + v('contrast') / 100;
        const hi = v('highlights') / 100, sh = v('shadows') / 100, wh = v('whites') / 100, bl = v('blacks') / 100;
        const temp = v('temperature') / 100, tint = v('tint') / 100, vib = v('vibrance') / 100, sat = v('saturation') / 100;
        pixels((d) => {
          for (let i = 0; i < d.length; i += 4) {
            if (!d[i + 3]) continue;
            let r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
            r *= ex; gg *= ex; b *= ex;
            r += temp * 0.12; b -= temp * 0.12; gg -= tint * 0.1;
            const L0 = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
            const hw = Math.max(0, Math.min(1, (L0 - 0.4) / 0.6)), sw = Math.max(0, Math.min(1, 1 - L0 / 0.6));
            const add = hi * hw * 0.35 + sh * sw * 0.35;
            r += add + wh * 0.25 * r + bl * 0.2 * (1 - r);
            gg += add + wh * 0.25 * gg + bl * 0.2 * (1 - gg);
            b += add + wh * 0.25 * b + bl * 0.2 * (1 - b);
            r = (r - 0.5) * con + 0.5; gg = (gg - 0.5) * con + 0.5; b = (b - 0.5) * con + 0.5;
            const L = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
            const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
            const curSat = mx > 0 ? (mx - mn) / mx : 0;
            const f = sat * (1 + vib * (1 - curSat));
            d[i] = clamp255((L + (r - L) * f) * 255);
            d[i + 1] = clamp255((L + (gg - L) * f) * 255);
            d[i + 2] = clamp255((L + (b - L) * f) * 255);
          }
        });
        break;
      }
      case 'levels':
      case 'posterize': {
        const T = new Uint8ClampedArray(256);
        if (fx.type === 'levels') {
          const ib = v('inBlack'), iw = Math.max(ib + 1, v('inWhite')), gm = Math.max(0.01, v('gamma')), ob = v('outBlack'), ow = v('outWhite');
          for (let x = 0; x < 256; x++) T[x] = ob + (ow - ob) * Math.pow(Math.max(0, Math.min(1, (x - ib) / (iw - ib))), 1 / gm);
        } else {
          const n = Math.max(2, Math.round(v('levels')));
          for (let x = 0; x < 256; x++) T[x] = Math.round((Math.round((x / 255) * (n - 1)) / (n - 1)) * 255);
        }
        pixels((d) => { for (let i = 0; i < d.length; i += 4) { d[i] = T[d[i]]; d[i + 1] = T[d[i + 1]]; d[i + 2] = T[d[i + 2]]; } });
        break;
      }
      case 'noise': {
        const amt = (v('amount') / 100) * 255, mono = v('mono') >= 1;
        let seed = (Math.round(lt * (fps || 30)) * 2654435761) >>> 0 || 1;
        const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return ((seed >>> 0) / 4294967296) - 0.5; };
        pixels((d) => {
          for (let i = 0; i < d.length; i += 4) {
            if (!d[i + 3]) continue;
            if (mono) { const n = rnd() * amt; d[i] = clamp255(d[i] + n); d[i + 1] = clamp255(d[i + 1] + n); d[i + 2] = clamp255(d[i + 2] + n); }
            else { d[i] = clamp255(d[i] + rnd() * amt); d[i + 1] = clamp255(d[i + 1] + rnd() * amt); d[i + 2] = clamp255(d[i + 2] + rnd() * amt); }
          }
        });
        break;
      }
      case 'mosaic': {
        const bs = Math.max(1, v('size') * k);
        const sw = Math.max(1, Math.round(W / bs)), shh = Math.max(1, Math.round(H / bs));
        const small = layerCanvas(sw, shh);
        const sg = small.getContext('2d');
        sg.imageSmoothingEnabled = true;
        sg.drawImage(lc, 0, 0, sw, shh);
        g.save();
        g.clearRect(0, 0, W, H);
        g.imageSmoothingEnabled = false;
        g.drawImage(small, 0, 0, W, H);
        g.restore();
        break;
      }
      case 'sharpen': {
        const a = v('amount') / 100;
        if (a <= 0) break;
        const img = g.getImageData(0, 0, W, H);
        const src = new Uint8ClampedArray(img.data), d = img.data, row = W * 4;
        for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
          const i = y * row + x * 4;
          for (let c = 0; c < 3; c++) {
            const o = i + c;
            d[o] = clamp255(src[o] * (1 + 4 * a) - a * (src[o - 4] + src[o + 4] + src[o - row] + src[o + row]));
          }
        }
        g.putImageData(img, 0, 0);
        break;
      }
      case 'rgbSplit': {
        const dist = v('amount') * k, ang = (v('angle') * Math.PI) / 180;
        const dx = Math.round(Math.cos(ang) * dist), dy = Math.round(Math.sin(ang) * dist);
        if (!dx && !dy) break;
        const img = g.getImageData(0, 0, W, H);
        const src = new Uint8ClampedArray(img.data), d = img.data;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const rx = Math.min(W - 1, Math.max(0, x - dx)), ry = Math.min(H - 1, Math.max(0, y - dy));
          const bx = Math.min(W - 1, Math.max(0, x + dx)), by = Math.min(H - 1, Math.max(0, y + dy));
          const ri = (ry * W + rx) * 4, bi = (by * W + bx) * 4;
          d[i] = src[ri];
          d[i + 2] = src[bi + 2];
          d[i + 3] = Math.max(src[i + 3], src[ri + 3], src[bi + 3]);
        }
        g.putImageData(img, 0, 0);
        break;
      }
      case 'waveWarp': {
        const amp = v('amplitude') * k, wl = Math.max(1, v('wavelength') * k), ph = v('speed') * lt * Math.PI * 2;
        const copy = layerCanvas(W, H);
        copy.getContext('2d').drawImage(lc, 0, 0);
        g.clearRect(0, 0, W, H);
        if (v('direction') >= 1) {
          for (let x = 0; x < W; x++) g.drawImage(copy, x, 0, 1, H, x, amp * Math.sin((x / wl) * Math.PI * 2 + ph), 1, H);
        } else {
          for (let y = 0; y < H; y++) g.drawImage(copy, 0, y, W, 1, amp * Math.sin((y / wl) * Math.PI * 2 + ph), y, W, 1);
        }
        break;
      }
      case 'gradientRamp': {
        const tmp = layerCanvas(W, H);
        const tg = tmp.getContext('2d');
        const ang = (v('angle') * Math.PI) / 180;
        const dx = (Math.cos(ang) * W) / 2, dy = (Math.sin(ang) * H) / 2;
        const gr = tg.createLinearGradient(W / 2 - dx, H / 2 - dy, W / 2 + dx, H / 2 + dy);
        gr.addColorStop(0, v('colorA'));
        gr.addColorStop(1, v('colorB'));
        tg.fillStyle = gr;
        tg.fillRect(0, 0, W, H);
        tg.globalCompositeOperation = 'destination-in';
        tg.drawImage(lc, 0, 0);
        g.save();
        g.globalAlpha = v('opacity') / 100;
        g.globalCompositeOperation = GRAD_BLEND[Math.round(v('blend'))] || 'source-over';
        g.drawImage(tmp, 0, 0);
        g.restore();
        break;
      }
    }
  }
}

/** Mirror (needs an untouched copy of the layer). axis: 0 L→R, 1 R→L, 2 T→B, 3 B→T */
function applyMirror(lc, axis) {
  const W = lc.width, H = lc.height;
  const copy = layerCanvas(W, H);
  copy.getContext('2d').drawImage(lc, 0, 0);
  const g = lc.getContext('2d');
  g.save();
  if (axis <= 1) {
    const half = Math.floor(W / 2);
    g.clearRect(axis === 0 ? half : 0, 0, W - half, H);
    g.translate(W, 0);
    g.scale(-1, 1);
    if (axis === 0) g.drawImage(copy, 0, 0, half, H, 0, 0, half, H);
    else g.drawImage(copy, half, 0, W - half, H, half, 0, W - half, H);
  } else {
    const half = Math.floor(H / 2);
    g.clearRect(0, axis === 2 ? half : 0, W, H - half);
    g.translate(0, H);
    g.scale(1, -1);
    if (axis === 2) g.drawImage(copy, 0, 0, W, half, 0, 0, W, half);
    else g.drawImage(copy, 0, half, W, H - half, 0, half, W, H - half);
  }
  g.restore();
}

function maskVal(clip, m, key, lt) {
  const v = A.propValue(clip, `mask.${m.id}.${key}`, lt);
  return v === undefined ? m[key] : v;
}

/** Apply After Effects style masks to a layer canvas (content centred at w/2,h/2, k px per content px). */
function applyMasks(lc, clip, lt, k) {
  const masks = clip.masks || [];
  if (!masks.length) return;
  const W = lc.width, H = lc.height;
  const acc = layerCanvas(W, H);
  const ag = acc.getContext('2d');
  masks.forEach((m, idx) => {
    const one = layerCanvas(W, H);
    const og = one.getContext('2d');
    const feather = Math.max(0, maskVal(clip, m, 'feather', lt)) * k;
    const opacity = Math.max(0, Math.min(1, maskVal(clip, m, 'opacity', lt) / 100));
    const ex = (maskVal(clip, m, 'expansion', lt) || 0);
    og.save();
    if (feather > 0) og.filter = `blur(${feather / 2}px)`;
    og.translate(W / 2 + maskVal(clip, m, 'x', lt) * k, H / 2 + maskVal(clip, m, 'y', lt) * k);
    og.rotate(((maskVal(clip, m, 'rotation', lt) || 0) * Math.PI) / 180);
    og.scale(k, k);
    const mw = Math.max(0, maskVal(clip, m, 'width', lt) + ex * 2), mh = Math.max(0, maskVal(clip, m, 'height', lt) + ex * 2);
    og.beginPath();
    if (m.shape === 'path' && m.points && m.points.length > 2) {
      m.points.forEach(([px, py], i) => (i ? og.lineTo(px, py) : og.moveTo(px, py)));
      og.closePath();
    } else if (m.shape === 'rect') og.rect(-mw / 2, -mh / 2, mw, mh);
    else og.ellipse(0, 0, mw / 2, mh / 2, 0, 0, Math.PI * 2);
    og.fillStyle = `rgba(255,255,255,${opacity})`;
    if (m.invert) {
      og.restore();
      og.save();
      og.fillStyle = `rgba(255,255,255,${opacity})`;
      og.fillRect(0, 0, W, H);
      og.globalCompositeOperation = 'destination-out';
      if (feather > 0) og.filter = `blur(${feather / 2}px)`;
      og.translate(W / 2 + maskVal(clip, m, 'x', lt) * k, H / 2 + maskVal(clip, m, 'y', lt) * k);
      og.rotate(((maskVal(clip, m, 'rotation', lt) || 0) * Math.PI) / 180);
      og.scale(k, k);
      og.beginPath();
      if (m.shape === 'path' && m.points && m.points.length > 2) {
        m.points.forEach(([px, py], i) => (i ? og.lineTo(px, py) : og.moveTo(px, py)));
        og.closePath();
      } else if (m.shape === 'rect') og.rect(-mw / 2, -mh / 2, mw, mh);
      else og.ellipse(0, 0, mw / 2, mh / 2, 0, 0, Math.PI * 2);
      og.fillStyle = '#fff';
    }
    og.fill();
    og.restore();
    const mode = m.mode || 'add';
    if (idx === 0 && mode === 'subtract') {
      ag.fillStyle = '#fff';
      ag.fillRect(0, 0, W, H);
    }
    ag.globalCompositeOperation = mode === 'subtract' ? 'destination-out' : mode === 'intersect' && idx > 0 ? 'destination-in' : 'source-over';
    ag.drawImage(one, 0, 0);
  });
  const g = lc.getContext('2d');
  g.save();
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(acc, 0, 0);
  g.restore();
}

/** Apply this clip's transform (and its parents', After Effects style parenting) to ctx. */
function applyTransform(ctx, project, clip, t, extra = { x: 0, y: 0, s: 1 }, depth = 0) {
  const W = project.settings.width, H = project.settings.height;
  if (clip.parentId && depth < 20) {
    const par = project.clips.find((c) => c.id === clip.parentId);
    if (par) {
      applyTransform(ctx, project, par, t, undefined, depth + 1);
      ctx.translate(-W / 2, -H / 2);
    }
  }
  const lt = Math.max(0, Math.min(clip.duration, t - clip.start));
  const x = A.propValue(clip, 'x', lt) + (extra ? extra.x : 0);
  const y = A.propValue(clip, 'y', lt) + (extra ? extra.y : 0);
  const s = (A.propValue(clip, 'scale', lt) / 100) * (extra ? extra.s : 1);
  const rot = A.propValue(clip, 'rotation', lt);
  ctx.translate(W / 2 + x, H / 2 + y);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.scale(s, s);
  ctx.translate(-(A.propValue(clip, 'anchorX', lt) || 0), -(A.propValue(clip, 'anchorY', lt) || 0));
}

function parentScale(project, clip) {
  let k = 1, q = clip, n = 0;
  while (q && q.parentId && n++ < 20) {
    q = project.clips.find((c) => c.id === q.parentId);
    if (q) k *= Math.abs(A.propValue(q, 'scale', 0) / 100) || 1;
  }
  return k;
}

/**
 * Draw one clip. `source` is a drawable (video/img/canvas) for media clips.
 * ctx is expected to have a transform where 1 unit == 1 project pixel; `scale` is that factor (for filter px).
 */
export function drawClip(ctx, project, clip, t, source, scale = 1) {
  const W = project.settings.width, H = project.settings.height;
  const lt = t - clip.start;
  const media = mediaOf(project, clip);
  if (clip.type === 'media' && (!source || !media)) return;
  if (clip.type === 'adjustment' && !source) return;

  let dx = 0, dy = 0, ds = 1;
  const s0 = A.propValue(clip, 'scale', lt) / 100;
  let alpha = Math.max(0, Math.min(1, A.propValue(clip, 'opacity', lt) / 100));
  let wipe = null;

  const tin = clip.transitionIn, tout = clip.transitionOut;
  const applyTr = (tr, p, dir) => {
    const e = easeOut(Math.max(0, Math.min(1, p)));
    switch (tr.type) {
      case 'fade': alpha *= p; break;
      case 'slideLeft': dx += dir * -(1 - e) * W; break;
      case 'slideRight': dx += dir * (1 - e) * W; break;
      case 'slideUp': dy += dir * (1 - e) * H; break;
      case 'slideDown': dy += dir * -(1 - e) * H; break;
      case 'zoom': ds *= e; alpha *= p; break;
      case 'wipe': wipe = { p: e, dir }; break;
    }
  };
  if (tin && tin.type !== 'none' && lt < tin.duration) applyTr(tin, lt / tin.duration, 1);
  if (tout && tout.type !== 'none' && clip.duration - lt < tout.duration) applyTr(tout, (clip.duration - lt) / tout.duration, -1);
  const s = s0 * ds;
  if (alpha <= 0.001 || s === 0) return;

  const isAdj = clip.type === 'adjustment';
  const { w, h } = contentSize(clip, media, W, H, ctx);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = clip.blendMode && clip.blendMode !== 'normal' ? clip.blendMode : 'source-over';
  if (wipe) {
    ctx.beginPath();
    if (wipe.dir > 0) ctx.rect(0, 0, W * wipe.p, H);
    else ctx.rect(W * (1 - wipe.p), 0, W * wipe.p, H);
    ctx.clip();
  }
  const pk = parentScale(project, clip);
  ctx.filter = buildFilter(clip, lt, scale * s * pk);
  if (isAdj) ctx.translate(W / 2, H / 2);
  else applyTransform(ctx, project, clip, t, { x: dx, y: dy, s: ds });

  const crop = (clip.effects || []).find((f) => f.enabled && f.type === 'crop');
  if (crop) {
    const l = fxVal(clip, crop, 'left', lt) / 100, r = fxVal(clip, crop, 'right', lt) / 100;
    const tp = fxVal(clip, crop, 'top', lt) / 100, b = fxVal(clip, crop, 'bottom', lt) / 100;
    ctx.beginPath();
    ctx.rect(-w / 2 + w * l, -h / 2 + h * tp, w * Math.max(0, 1 - l - r), h * Math.max(0, 1 - tp - b));
    ctx.clip();
  }

  const needsLayer = (clip.masks && clip.masks.length) || (clip.effects || []).some((f) => f.enabled && LAYER_FX.has(f.type) && (f.type !== 'lut' || f.params.file));
  const drawContent = (g) => {
    if (clip.type === 'media' || isAdj) g.drawImage(source, -w / 2, -h / 2, w, h);
    else if (clip.type === 'text') drawText(g, clip, lt);
    else if (clip.type === 'shape') drawShape(g, clip);
  };
  if (needsLayer) {
    // render content at device resolution into an offscreen layer, process pixels, then composite
    const k = Math.min(4, Math.max(0.1, scale * (isAdj ? 1 : s * pk)));
    const lc = layerCanvas(w * k, h * k);
    const g = lc.getContext('2d', { willReadFrequently: true });
    g.scale(k, k);
    g.translate(w / 2, h / 2);
    drawContent(g);
    g.setTransform(1, 0, 0, 1, 0, 0); // effects & masks work in plain layer pixels
    applyLayerEffects(lc, clip, lt, k, project.settings.fps);
    const mir = (clip.effects || []).filter((f) => f.enabled && f.type === 'mirror');
    for (const f of mir) applyMirror(lc, Math.round(fxVal(clip, f, 'axis', lt)));
    applyMasks(lc, clip, lt, k);
    ctx.drawImage(lc, -w / 2, -h / 2, w, h);
  } else {
    drawContent(ctx);
  }
  ctx.restore();
}

function hasVisualEffect(clip) {
  return (clip.effects || []).some((f) => f.enabled) || (clip.masks && clip.masks.length);
}

/** Track matte source: the clip directly above (next visible video track) at time t. */
function matteSourceFor(project, clips, clip) {
  const order = project.tracks.filter((tr) => tr.kind === 'video' && !tr.hidden).map((tr) => tr.id);
  const above = order[order.indexOf(clip.trackId) + 1];
  return above ? clips.find((c) => c.trackId === above) : null;
}

function offscreenLike(ctx) {
  const c = layerCanvas(ctx.canvas.width, ctx.canvas.height);
  return c;
}

/** Draw a full frame. getSource(clip, media) -> drawable or null */
export function drawFrame(ctx, project, t, getSource, scale = 1) {
  const W = project.settings.width, H = project.settings.height;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.fillStyle = project.settings.background || '#000';
  ctx.fillRect(0, 0, W, H);
  const clips = visualClipsAt(project, t);
  const usedAsMatte = new Set();
  for (const c of clips) {
    if (c.matte) {
      const m = matteSourceFor(project, clips, c);
      if (m) usedAsMatte.add(m.id);
    }
  }
  const srcOf = (clip) => (clip.type === 'media' ? getSource(clip, mediaOf(project, clip)) : null);
  for (const clip of clips) {
    if (usedAsMatte.has(clip.id)) continue;
    if (clip.type === 'adjustment') {
      if (!hasVisualEffect(clip)) continue;
      const snap = offscreenLike(ctx);
      snap.getContext('2d').drawImage(ctx.canvas, 0, 0);
      drawClip(ctx, project, clip, t, snap, scale);
      continue;
    }
    const matte = clip.matte ? matteSourceFor(project, clips, clip) : null;
    if (!matte) {
      drawClip(ctx, project, clip, t, srcOf(clip), scale);
      continue;
    }
    // render layer and matte separately, combine, then composite
    const lay = offscreenLike(ctx), mat = offscreenLike(ctx);
    const lg = lay.getContext('2d', { willReadFrequently: true }), mg = mat.getContext('2d', { willReadFrequently: true });
    lg.setTransform(scale, 0, 0, scale, 0, 0);
    mg.setTransform(scale, 0, 0, scale, 0, 0);
    drawClip(lg, project, { ...clip, blendMode: 'normal' }, t, srcOf(clip), scale);
    drawClip(mg, project, { ...matte, blendMode: 'normal' }, t, srcOf(matte), scale);
    if (clip.matte === 'luma' || clip.matte === 'lumaInverted') {
      const img = mg.getImageData(0, 0, mat.width, mat.height);
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        d[i + 3] = ((0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) * d[i + 3]) / 255;
      }
      mg.putImageData(img, 0, 0);
    }
    lg.setTransform(1, 0, 0, 1, 0, 0);
    lg.globalCompositeOperation = clip.matte.endsWith('Inverted') ? 'destination-out' : 'destination-in';
    lg.drawImage(mat, 0, 0);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = clip.blendMode && clip.blendMode !== 'normal' ? clip.blendMode : 'source-over';
    ctx.drawImage(lay, 0, 0);
    ctx.restore();
  }
}

/** Seek a video element precisely and wait for the frame. */
export function seekVideo(v, time, timeout = 8000) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      v.removeEventListener('seeked', done);
      v.removeEventListener('loadeddata', onLoaded);
      resolve();
    };
    const onLoaded = () => {
      if (Math.abs(v.currentTime - time) < 0.001) done();
      else v.currentTime = time;
    };
    const timer = setTimeout(done, timeout);
    v.addEventListener('seeked', done);
    if (v.readyState < 1) {
      v.addEventListener('loadeddata', onLoaded);
      return;
    }
    if (Math.abs(v.currentTime - time) < 0.0005 && v.readyState >= 2) return done();
    v.currentTime = time;
  });
}

export function waitImage(img) {
  if (img.complete && img.naturalWidth) return Promise.resolve();
  return new Promise((r) => {
    img.addEventListener('load', r, { once: true });
    img.addEventListener('error', r, { once: true });
    setTimeout(r, 8000);
  });
}

/** Render a single frame precisely (seeking videos) into a new canvas. Used for Claude's renderFrame. */
export async function renderStill(project, t, pool, maxWidth = 1280) {
  const W = project.settings.width, H = project.settings.height;
  const scale = Math.min(1, maxWidth / W);
  const c = document.createElement('canvas');
  c.width = Math.round(W * scale);
  c.height = Math.round(H * scale);
  const ctx = c.getContext('2d');
  const clips = visualClipsAt(project, t);
  const sources = new Map();
  await preloadLuts(project);
  await Promise.all(
    clips.map(async (clip) => {
      const media = mediaOf(project, clip);
      if (!media) return;
      let src = null;
      if (media.type === 'image') {
        const img = pool.image(media);
        await waitImage(img);
        src = img;
      } else if (media.type === 'lottie') {
        const l = pool.lottie('still:' + clip.id, media);
        await l.ready;
        src = l.at(sourceTime(clip, t));
      } else if (media.type === 'video') {
        const v = pool.video('still:' + clip.id, media);
        v.muted = true;
        await seekVideo(v, Math.min(sourceTime(clip, t), (media.duration || 1) - 0.01));
        src = v;
      }
      if (src) {
        src = await ofxExact(project, clip, media, src, t - clip.start);
        sources.set(clip.id, src);
      }
    })
  );
  drawFrame(ctx, project, t, (clip) => sources.get(clip.id), scale);
  return c;
}
