// Export: renderer pushes raw RGBA frames, we pipe them to FFmpeg and mix all audio with a filter graph.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ffmpegPath } = require('./media');

function atempoChain(speed) {
  const parts = [];
  let s = speed;
  while (s > 2) { parts.push('atempo=2'); s /= 2; }
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-4) parts.push(`atempo=${s.toFixed(5)}`);
  return parts;
}

function volumeExpr(clip) {
  const kfs = clip.keyframes && clip.keyframes.volume;
  if (!kfs || !kfs.length) return `volume=${((clip.volume ?? 100) / 100).toFixed(4)}`;
  const g = (v) => (v / 100).toFixed(4);
  let expr = g(kfs[kfs.length - 1].v);
  for (let i = kfs.length - 2; i >= 0; i--) {
    const a = kfs[i], b = kfs[i + 1];
    const seg = a.ease === 'hold' ? g(a.v) : `${g(a.v)}+(${g(b.v)}-${g(a.v)})*(t-${a.t.toFixed(4)})/${Math.max(1e-4, b.t - a.t).toFixed(4)}`;
    expr = `if(lt(t,${b.t.toFixed(4)}),${seg},${expr})`;
  }
  expr = `if(lt(t,${kfs[0].t.toFixed(4)}),${g(kfs[0].v)},${expr})`;
  return `volume='${expr}':eval=frame`;
}

function audioClips(project, range) {
  const tracks = Object.fromEntries(project.tracks.map((t) => [t.id, t]));
  return project.clips.filter((c) => {
    if (c.type !== 'media') return false;
    const m = project.media.find((m) => m.id === c.mediaId);
    if (!m || !m.hasAudio) return false;
    const t = tracks[c.trackId];
    if (!t || t.muted) return false;
    if (t.kind === 'video' && c.muted) return false;
    if ((c.volume ?? 100) <= 0 && !(c.keyframes && c.keyframes.volume)) return false;
    return c.start < range.end && c.start + c.duration > range.start;
  });
}

function buildArgs(project, opts) {
  const { width, height, fps } = project.settings;
  const range = { start: opts.start, end: opts.end };
  const total = range.end - range.start;
  const args = ['-hide_banner', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0'];
  const clips = audioClips(project, range);
  const filters = [];
  const labels = [];
  clips.forEach((c, i) => {
    const m = project.media.find((m) => m.id === c.mediaId);
    args.push('-i', m.path);
    const idx = i + 1;
    // part of clip inside the export range
    const visStart = Math.max(c.start, range.start);
    const visEnd = Math.min(c.start + c.duration, range.end);
    const skip = visStart - c.start; // timeline seconds skipped at clip head
    const srcIn = c.in + skip * c.speed;
    const srcOut = c.in + (visEnd - c.start) * c.speed;
    const chain = [
      `atrim=start=${srcIn.toFixed(4)}:end=${srcOut.toFixed(4)}`,
      'asetpts=PTS-STARTPTS',
      'aformat=sample_rates=48000:channel_layouts=stereo',
      ...atempoChain(c.speed),
    ];
    // volume keyframes are in clip-local time; shift by skipped head
    const vClip = skip > 0 && c.keyframes && c.keyframes.volume
      ? { ...c, keyframes: { volume: c.keyframes.volume.map((k) => ({ ...k, t: k.t - skip })) } }
      : c;
    chain.push(volumeExpr(vClip));
    const len = visEnd - visStart;
    if (c.transitionIn && c.transitionIn.type === 'fade' && skip < c.transitionIn.duration) {
      chain.push(`afade=t=in:st=0:d=${Math.max(0.01, c.transitionIn.duration - skip).toFixed(4)}`);
    }
    if (c.transitionOut && c.transitionOut.type === 'fade') {
      const outStart = c.duration - c.transitionOut.duration - skip;
      if (outStart < len) chain.push(`afade=t=out:st=${Math.max(0, outStart).toFixed(4)}:d=${c.transitionOut.duration.toFixed(4)}`);
    }
    const delayMs = Math.round((visStart - range.start) * 1000);
    if (delayMs > 0) chain.push(`adelay=delays=${delayMs}:all=1`);
    filters.push(`[${idx}:a]${chain.join(',')}[a${i}]`);
    labels.push(`[a${i}]`);
  });
  if (labels.length) {
    filters.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:dropout_transition=0,apad=whole_dur=${total.toFixed(4)},atrim=end=${total.toFixed(4)}[aout]`);
  } else {
    args.push('-f', 'lavfi', '-t', total.toFixed(4), '-i', 'anullsrc=r=48000:cl=stereo');
    filters.push(`[1:a]anull[aout]`);
  }
  args.push('-filter_complex', filters.join(';'), '-map', '0:v', '-map', '[aout]');
  const fmt = (opts.format || path.extname(opts.path).slice(1) || 'mp4').toLowerCase();
  if (fmt === 'webm') {
    args.push('-c:v', 'libvpx-vp9', '-crf', String(opts.crf ?? 32), '-b:v', '0', '-pix_fmt', 'yuv420p', '-c:a', 'libopus', '-b:a', '160k');
  } else if (fmt === 'mov' && opts.codec === 'prores') {
    args.push('-c:v', 'prores_ks', '-profile:v', '3', '-c:a', 'pcm_s16le');
  } else if (fmt === 'gif') {
    return null;
  } else {
    args.push('-c:v', 'libx264', '-preset', opts.preset || 'medium', '-crf', String(opts.crf ?? 18), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
  }
  args.push('-r', String(fps), '-t', total.toFixed(4), opts.path);
  return args;
}

class Exporter {
  constructor(project, opts, onProgress) {
    this.project = project;
    this.opts = opts;
    this.onProgress = onProgress;
    this.log = '';
    this.done = false;
    this.error = null;
  }

  start() {
    const args = buildArgs(this.project, this.opts);
    if (!args) throw new Error('지원하지 않는 형식입니다 (mp4, mov, webm 지원)');
    fs.mkdirSync(path.dirname(this.opts.path), { recursive: true });
    this.proc = spawn(ffmpegPath(), args, { windowsHide: true });
    this.proc.stderr.on('data', (d) => {
      this.log += d.toString();
      if (this.log.length > 200000) this.log = this.log.slice(-100000);
    });
    this.closed = new Promise((resolve) => {
      this.proc.on('close', (code) => {
        this.done = true;
        if (code !== 0 && !this.cancelled) this.error = `FFmpeg 오류 (code ${code}):\n${this.log.slice(-1500)}`;
        resolve(code);
      });
      this.proc.on('error', (e) => {
        this.error = String(e);
        this.done = true;
        resolve(-1);
      });
    });
    this.proc.stdin.on('error', () => {});
  }

  writeFrame(buf) {
    if (this.done) return Promise.reject(new Error(this.error || '인코더가 종료되었습니다'));
    return new Promise((resolve) => {
      if (this.proc.stdin.write(buf)) resolve();
      else this.proc.stdin.once('drain', resolve);
    });
  }

  async finish() {
    this.proc.stdin.end();
    await this.closed;
    if (this.error) throw new Error(this.error);
  }

  cancel() {
    this.cancelled = true;
    try { this.proc.stdin.destroy(); } catch (_) {}
    try { this.proc.kill('SIGKILL'); } catch (_) {}
  }
}

module.exports = { Exporter, buildArgs };
