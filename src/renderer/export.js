// Frame-accurate export: decode video clips sequentially via FFmpeg, composite each frame, pipe RGBA to the encoder.
import { visualClipsAt, mediaOf, sourceTime, drawFrame, waitImage } from './compositor.js';
import { preloadLuts, ofxExact } from './plugins.js';

const cf = window.cf;

function decodeSize(project, clip, media) {
  const W = project.settings.width, H = project.settings.height;
  const k = Math.min(W / media.width, H / media.height);
  let maxScale = clip.transform.scale;
  for (const kf of clip.keyframes.scale || []) maxScale = Math.max(maxScale, kf.v);
  const factor = Math.min(2, Math.max(1, maxScale / 100));
  let w = Math.min(media.width, media.width * k * factor);
  let h = Math.min(media.height, media.height * k * factor);
  w = Math.max(2, Math.round(w / 2) * 2);
  h = Math.max(2, Math.round(h / 2) * 2);
  return { w, h };
}

export async function runExport(project, opts, pool, { onProgress, isCancelled }) {
  const { width: W, height: H, fps } = project.settings;
  const frames = Math.max(1, Math.round((opts.end - opts.start) * fps));
  await preloadLuts(project);
  await cf.exportBegin(opts);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const decs = new Map(); // clipId -> {canvas, ctx, img}
  const t0 = performance.now();
  try {
    for (let i = 0; i < frames; i++) {
      if (isCancelled()) throw new Error('cancelled');
      const t = opts.start + i / fps;
      const active = visualClipsAt(project, t);
      const activeIds = new Set(active.map((c) => c.id));
      for (const [id] of decs) {
        if (!activeIds.has(id)) {
          cf.decodeClose('x:' + id);
          decs.delete(id);
        }
      }
      const sources = new Map();
      for (const clip of active) {
        const media = mediaOf(project, clip);
        if (!media) continue;
        if (media.type === 'image') {
          const img = pool.image(media);
          await waitImage(img);
          sources.set(clip.id, img);
        } else if (media.type === 'lottie') {
          const l = pool.lottie('x:' + clip.id, media);
          await l.ready;
          const c = l.at(sourceTime(clip, t));
          if (c) sources.set(clip.id, c);
        } else if (media.type === 'video') {
          let d = decs.get(clip.id);
          if (!d) {
            const { w, h } = decodeSize(project, clip, media);
            await cf.decodeOpen('x:' + clip.id, {
              mediaId: media.id,
              srcIn: sourceTime(clip, t),
              timelineLen: clip.start + clip.duration - t,
              speed: clip.speed || 1,
              fps,
              width: w,
              height: h,
            });
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            d = { canvas: c, ctx: c.getContext('2d'), img: new ImageData(w, h), has: false };
            decs.set(clip.id, d);
          }
          const buf = await cf.decodeNext('x:' + clip.id);
          if (buf && buf.byteLength === d.img.data.length) {
            d.img.data.set(new Uint8Array(buf.buffer || buf, buf.byteOffset || 0, buf.byteLength));
            d.ctx.putImageData(d.img, 0, 0);
            d.has = true;
          }
          if (d.has) sources.set(clip.id, d.canvas);
        }
      }
      for (const clip of active) {
        const src = sources.get(clip.id);
        if (src) sources.set(clip.id, await ofxExact(project, clip, mediaOf(project, clip), src, t - clip.start));
      }
      drawFrame(ctx, project, t, (clip) => sources.get(clip.id), 1);
      const data = ctx.getImageData(0, 0, W, H).data;
      await cf.exportFrame(data, (i + 1) / frames);
      if (onProgress && (i % 3 === 0 || i === frames - 1)) {
        const el = (performance.now() - t0) / 1000;
        onProgress({ frame: i + 1, frames, progress: (i + 1) / frames, fps: (i + 1) / el, eta: (el / (i + 1)) * (frames - i - 1) });
      }
    }
    await cf.decodeClose();
    await cf.exportEnd(false);
  } catch (e) {
    await cf.decodeClose();
    await cf.exportEnd(true);
    throw e;
  }
}
