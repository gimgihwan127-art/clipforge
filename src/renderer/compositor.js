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
  return clip.in + (t - clip.start) * (clip.speed || 1);
}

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

function drawShape(ctx, clip) {
  const s = clip.shape;
  ctx.beginPath();
  if (s.kind === 'ellipse') ctx.ellipse(0, 0, s.width / 2, s.height / 2, 0, 0, Math.PI * 2);
  else if (ctx.roundRect) ctx.roundRect(-s.width / 2, -s.height / 2, s.width, s.height, Math.min(s.radius || 0, s.width / 2, s.height / 2));
  else ctx.rect(-s.width / 2, -s.height / 2, s.width, s.height);
  if (s.fill) {
    ctx.fillStyle = s.fill;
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

const LAYER_FX = new Set(['chromaKey', 'tint', 'vignette', 'lut']);
let scratch = null;

function layerCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

function applyLayerEffects(lc, clip, lt) {
  const g = lc.getContext('2d', { willReadFrequently: true });
  for (const fx of clip.effects || []) {
    if (!fx.enabled || !LAYER_FX.has(fx.type)) continue;
    const v = (p) => fxVal(clip, fx, p, lt);
    if (fx.type === 'lut') {
      const L = getLut(v('file'));
      const amt = Math.max(0, Math.min(1, v('intensity') / 100));
      if (!L || amt <= 0) continue;
      const img = g.getImageData(0, 0, lc.width, lc.height);
      applyLut(img.data, L, amt);
      g.putImageData(img, 0, 0);
    } else if (fx.type === 'chromaKey') {
      const img = g.getImageData(0, 0, lc.width, lc.height);
      const d = img.data;
      const [kr, kg, kb] = A.hexToRgb(v('color'));
      const tol = (v('tolerance') / 100) * 442;
      const soft = Math.max(1, (v('softness') / 100) * 442);
      for (let i = 0; i < d.length; i += 4) {
        const dr = d[i] - kr, dg = d[i + 1] - kg, db = d[i + 2] - kb;
        const dist = Math.sqrt(dr * dr + dg * dg + db * db);
        if (dist < tol) d[i + 3] = 0;
        else if (dist < tol + soft) d[i + 3] = d[i + 3] * ((dist - tol) / soft);
      }
      g.putImageData(img, 0, 0);
    } else if (fx.type === 'tint') {
      g.save();
      g.globalCompositeOperation = 'source-atop';
      g.globalAlpha = v('amount') / 100;
      g.fillStyle = v('color');
      g.fillRect(0, 0, lc.width, lc.height);
      g.restore();
    } else if (fx.type === 'vignette') {
      g.save();
      g.globalCompositeOperation = 'source-atop';
      const cx = lc.width / 2, cy = lc.height / 2;
      const r = Math.hypot(cx, cy);
      const grad = g.createRadialGradient(cx, cy, r * (v('size') / 100) * 0.9, cx, cy, r);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0,0,0,${v('amount') / 100})`);
      g.fillStyle = grad;
      g.fillRect(0, 0, lc.width, lc.height);
      g.restore();
    }
  }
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

  let x = A.propValue(clip, 'x', lt);
  let y = A.propValue(clip, 'y', lt);
  let s = A.propValue(clip, 'scale', lt) / 100;
  const rot = A.propValue(clip, 'rotation', lt);
  let alpha = Math.max(0, Math.min(1, A.propValue(clip, 'opacity', lt) / 100));
  let wipe = null;

  const tin = clip.transitionIn, tout = clip.transitionOut;
  const applyTr = (tr, p, dir) => {
    const e = easeOut(Math.max(0, Math.min(1, p)));
    switch (tr.type) {
      case 'fade': alpha *= p; break;
      case 'slideLeft': x += dir * -(1 - e) * W; break;
      case 'slideRight': x += dir * (1 - e) * W; break;
      case 'slideUp': y += dir * (1 - e) * H; break;
      case 'slideDown': y += dir * -(1 - e) * H; break;
      case 'zoom': s *= e; alpha *= p; break;
      case 'wipe': wipe = { p: e, dir }; break;
    }
  };
  if (tin && tin.type !== 'none' && lt < tin.duration) applyTr(tin, lt / tin.duration, 1);
  if (tout && tout.type !== 'none' && clip.duration - lt < tout.duration) applyTr(tout, (clip.duration - lt) / tout.duration, -1);
  if (alpha <= 0.001 || s === 0) return;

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
  ctx.filter = buildFilter(clip, lt, scale * s);
  ctx.translate(W / 2 + x, H / 2 + y);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.scale(s, s);

  const crop = (clip.effects || []).find((f) => f.enabled && f.type === 'crop');
  if (crop) {
    const l = fxVal(clip, crop, 'left', lt) / 100, r = fxVal(clip, crop, 'right', lt) / 100;
    const tp = fxVal(clip, crop, 'top', lt) / 100, b = fxVal(clip, crop, 'bottom', lt) / 100;
    ctx.beginPath();
    ctx.rect(-w / 2 + w * l, -h / 2 + h * tp, w * Math.max(0, 1 - l - r), h * Math.max(0, 1 - tp - b));
    ctx.clip();
  }

  const needsLayer = (clip.effects || []).some((f) => f.enabled && LAYER_FX.has(f.type) && (f.type !== 'lut' || f.params.file));
  const drawContent = (g) => {
    if (clip.type === 'media') g.drawImage(source, -w / 2, -h / 2, w, h);
    else if (clip.type === 'text') drawText(g, clip, lt);
    else if (clip.type === 'shape') drawShape(g, clip);
  };
  if (needsLayer) {
    // render content at device resolution into an offscreen layer, process pixels, then composite
    const k = Math.min(4, Math.max(0.1, scale * s));
    const lc = layerCanvas(w * k, h * k);
    const g = lc.getContext('2d', { willReadFrequently: true });
    g.scale(k, k);
    g.translate(w / 2, h / 2);
    drawContent(g);
    applyLayerEffects(lc, clip, lt);
    ctx.drawImage(lc, -w / 2, -h / 2, w, h);
  } else {
    drawContent(ctx);
  }
  ctx.restore();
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
  for (const clip of visualClipsAt(project, t)) {
    const media = mediaOf(project, clip);
    const src = clip.type === 'media' ? getSource(clip, media) : null;
    drawClip(ctx, project, clip, t, src, scale);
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
