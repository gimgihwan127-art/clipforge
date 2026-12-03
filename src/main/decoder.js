// Sequential frame decoder used during export: FFmpeg decodes a clip's source range at the project
// frame rate (speed-adjusted) and hands raw RGBA frames to the renderer's compositor one by one.
const { spawn } = require('child_process');
const { ffmpegPath } = require('./media');

class ClipDecoder {
  constructor({ file, srcIn, timelineLen, speed, fps, width, height }) {
    this.frameSize = width * height * 4;
    this.width = width;
    this.height = height;
    this.chunks = [];
    this.buffered = 0;
    this.ended = false;
    this.waiters = [];
    this.last = null;
    const vf = [
      `setpts=(PTS-STARTPTS)/${speed}`,
      `fps=${fps}`,
      `scale=${width}:${height}:flags=bicubic`,
      'format=rgba',
    ].join(',');
    const args = ['-hide_banner', '-loglevel', 'error', '-ss', srcIn.toFixed(4), '-i', file, '-an', '-vf', vf, '-frames:v', String(Math.ceil(timelineLen * fps) + 2), '-f', 'rawvideo', 'pipe:1'];
    this.proc = spawn(ffmpegPath(), args, { windowsHide: true });
    this.proc.stdout.on('data', (d) => {
      this.chunks.push(d);
      this.buffered += d.length;
      if (this.buffered > this.frameSize * 6) this.proc.stdout.pause();
      this.flush();
    });
    this.proc.stdout.on('end', () => {
      this.ended = true;
      this.flush();
    });
    this.proc.on('error', () => {
      this.ended = true;
      this.flush();
    });
    this.proc.stderr.on('data', () => {});
  }

  take() {
    const out = Buffer.allocUnsafe(this.frameSize);
    let off = 0;
    while (off < this.frameSize) {
      const c = this.chunks[0];
      const need = this.frameSize - off;
      if (c.length <= need) {
        c.copy(out, off);
        off += c.length;
        this.chunks.shift();
      } else {
        c.copy(out, off, 0, need);
        this.chunks[0] = c.subarray(need);
        off += need;
      }
    }
    this.buffered -= this.frameSize;
    if (this.buffered < this.frameSize * 3) this.proc.stdout.resume();
    return out;
  }

  flush() {
    while (this.waiters.length && (this.buffered >= this.frameSize || this.ended)) {
      const w = this.waiters.shift();
      if (this.buffered >= this.frameSize) this.last = this.take();
      w(this.last); // at end of stream we repeat the last frame (or null)
    }
  }

  next() {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.flush();
    });
  }

  close() {
    try { this.proc.kill('SIGKILL'); } catch (_) {}
  }
}

module.exports = { ClipDecoder };
