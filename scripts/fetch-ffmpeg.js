// Puts an FFmpeg binary for the target platform into vendor/bin (bundled as resources/bin by electron-builder).
// Usage: node scripts/fetch-ffmpeg.js [platform] [arch]   (defaults to the current machine)
const fs = require('fs');
const path = require('path');
const https = require('https');
const zlib = require('zlib');

const platform = process.argv[2] || process.platform;
const arch = process.argv[3] || process.arch;
const outDir = path.join(__dirname, '..', 'vendor', 'bin');
const exe = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, exe);

if (platform === process.platform && arch === process.arch) {
  const src = require('ffmpeg-static');
  fs.copyFileSync(src, out);
  fs.chmodSync(out, 0o755);
  console.log('copied', src, '->', out);
  return;
}

const pkg = require('ffmpeg-static/package.json');
const tag = pkg['ffmpeg-static']['binary-release-tag'];
const url = `https://github.com/eugeneware/ffmpeg-static/releases/download/${tag}/ffmpeg-${platform}-${arch}.gz`;
function get(u, cb) {
  https.get(u, (res) => {
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) return get(res.headers.location, cb);
    if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode} for ${u}`);
    cb(res);
  });
}
console.log('downloading', url);
get(url, (res) => {
  res.pipe(zlib.createGunzip()).pipe(fs.createWriteStream(out)).on('finish', () => {
    fs.chmodSync(out, 0o755);
    console.log('saved', out, fs.statSync(out).size, 'bytes');
    process.exit(0);
  });
});
