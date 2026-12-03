// Media helpers built on FFmpeg: probing, thumbnails, waveforms, silence & scene detection.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

function ffmpegPath() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  // Packaged app: bundled binary in resources/bin
  if (process.resourcesPath) {
    const bundled = path.join(process.resourcesPath, 'bin', exe);
    if (fs.existsSync(bundled)) return bundled;
  }
  try {
    const p = require('ffmpeg-static');
    if (p && fs.existsSync(p)) return p;
  } catch (_) {}
  return exe; // fall back to PATH
}

function run(args, { onStderr } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath(), args, { windowsHide: true });
    let out = Buffer.alloc(0);
    let err = '';
    proc.stdout.on('data', (d) => (out = Buffer.concat([out, d])));
    proc.stderr.on('data', (d) => {
      err += d.toString();
      if (onStderr) onStderr(d.toString());
      if (err.length > 4e6) err = err.slice(-2e6);
    });
    proc.on('error', reject);
    proc.on('close', (code) => resolve({ code, stdout: out, stderr: err }));
  });
}

const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];
const AUDIO_EXT = ['.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.opus', '.wma'];

/** Lottie (Bodymovin) JSON animation */
function probeLottie(file) {
  let j;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`JSON을 읽을 수 없습니다: ${path.basename(file)} (${e.message})`);
  }
  if (!j || typeof j.fr !== 'number' || typeof j.op !== 'number' || !Array.isArray(j.layers) || !j.w || !j.h) {
    throw new Error(`Lottie 애니메이션 파일이 아닙니다: ${path.basename(file)}`);
  }
  const frames = j.op - (j.ip || 0);
  return {
    path: file,
    name: path.basename(file),
    type: 'lottie',
    duration: Math.max(1 / j.fr, frames / j.fr),
    width: Math.round(j.w),
    height: Math.round(j.h),
    fps: j.fr,
    hasAudio: false,
    hasVideo: true,
    lottie: { ip: j.ip || 0, op: j.op, fr: j.fr, name: j.nm || '' },
  };
}

async function probe(file) {
  if (!fs.existsSync(file)) throw new Error(`파일이 없습니다: ${file}`);
  if (path.extname(file).toLowerCase() === '.json') return probeLottie(file);
  const { stderr } = await run(['-hide_banner', '-i', file]);
  const ext = path.extname(file).toLowerCase();
  const durM = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(stderr);
  const duration = durM ? +durM[1] * 3600 + +durM[2] * 60 + +durM[3] : 0;
  const vM = /Stream #.*?Video:.*?(\d{2,5})x(\d{2,5})/.exec(stderr);
  const fpsM = /([\d.]+)\s*fps/.exec(stderr);
  const hasAudio = /Stream #.*?Audio:/.test(stderr);
  const attachedPic = /Video:.*\(attached pic\)/.test(stderr);
  let type;
  if (IMAGE_EXT.includes(ext)) type = 'image';
  else if (vM && !attachedPic && !AUDIO_EXT.includes(ext)) type = 'video';
  else if (hasAudio) type = 'audio';
  else if (vM) type = 'image';
  else throw new Error(`지원하지 않는 미디어 형식입니다: ${path.basename(file)}`);
  let width = vM ? +vM[1] : 0;
  let height = vM ? +vM[2] : 0;
  // rotated phone videos
  const rot = /rotate\s*:\s*(-?\d+)|displaymatrix: rotation of (-?[\d.]+)/.exec(stderr);
  if (rot && Math.abs(Math.round(+(rot[1] || rot[2]))) % 180 === 90) [width, height] = [height, width];
  return {
    path: file,
    name: path.basename(file),
    type,
    duration: type === 'image' ? 0 : duration,
    width,
    height,
    fps: fpsM ? +fpsM[1] : 0,
    hasAudio: type !== 'image' && hasAudio,
    hasVideo: type !== 'audio',
  };
}

function cacheDir() {
  const dir = path.join(os.homedir(), '.clipforge', 'cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cacheKey(file) {
  const st = fs.statSync(file);
  return crypto.createHash('md5').update(`${file}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16);
}

async function thumbnail(info) {
  if (info.type === 'audio' || info.type === 'lottie') return null;
  const out = path.join(cacheDir(), cacheKey(info.path) + '_thumb.jpg');
  if (fs.existsSync(out)) return out;
  const ss = info.type === 'video' ? Math.min(1, info.duration / 3) : 0;
  await run(['-hide_banner', '-y', '-ss', String(ss), '-i', info.path, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', out]);
  return fs.existsSync(out) ? out : null;
}

async function waveform(info) {
  if (!info.hasAudio) return null;
  const out = path.join(cacheDir(), cacheKey(info.path) + '_wave.png');
  if (fs.existsSync(out)) return out;
  const w = Math.max(400, Math.min(8000, Math.round(info.duration * 40)));
  await run([
    '-hide_banner', '-y', '-i', info.path,
    '-filter_complex', `aformat=channel_layouts=mono,compand=gain=4,showwavespic=s=${w}x96:colors=#7dd3fc`,
    '-frames:v', '1', out,
  ]);
  return fs.existsSync(out) ? out : null;
}

/** Detect silent parts (for "cut the silences" edits). */
async function detectSilence(file, { thresholdDb = -35, minDuration = 0.5 } = {}) {
  const { stderr } = await run(['-hide_banner', '-nostats', '-i', file, '-af', `silencedetect=noise=${thresholdDb}dB:d=${minDuration}`, '-vn', '-f', 'null', '-']);
  const res = [];
  let cur = null;
  for (const line of stderr.split('\n')) {
    let m = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (m) cur = { start: Math.max(0, +m[1]) };
    m = /silence_end:\s*([\d.]+)/.exec(line);
    if (m && cur) {
      cur.end = +m[1];
      cur.duration = +(cur.end - cur.start).toFixed(3);
      res.push(cur);
      cur = null;
    }
  }
  if (cur) res.push({ start: cur.start, end: null });
  return res;
}

/** Detect scene changes / cuts. */
async function detectScenes(file, { threshold = 0.3 } = {}) {
  const { stderr } = await run(['-hide_banner', '-nostats', '-i', file, '-an', '-vf', `scale=320:-2,select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-']);
  const times = [];
  for (const m of stderr.matchAll(/pts_time:([\d.]+)/g)) times.push(+(+m[1]).toFixed(3));
  return times;
}

/** Loudness stats (mean / max volume in dB). */
async function volumeStats(file) {
  const { stderr } = await run(['-hide_banner', '-nostats', '-i', file, '-af', 'volumedetect', '-vn', '-f', 'null', '-']);
  const mean = /mean_volume:\s*(-?[\d.]+)/.exec(stderr);
  const max = /max_volume:\s*(-?[\d.]+)/.exec(stderr);
  return { meanDb: mean ? +mean[1] : null, maxDb: max ? +max[1] : null };
}

module.exports = { ffmpegPath, run, probe, thumbnail, waveform, detectSilence, detectScenes, volumeStats };
