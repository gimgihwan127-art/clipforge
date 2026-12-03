// .cube LUT parser (Adobe / Resolve format). 1D LUTs are expanded to a 3D table so the renderer has one code path.
const fs = require('fs');

const cache = new Map(); // path -> {mtime, lut}

function parseCube(text) {
  let size3 = 0, size1 = 0;
  let min = [0, 0, 0], max = [1, 1, 1];
  let title = '';
  const vals = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === 'TITLE') title = line.slice(5).trim().replace(/^"|"$/g, '');
    else if (key === 'LUT_3D_SIZE') size3 = parseInt(parts[1], 10);
    else if (key === 'LUT_1D_SIZE') size1 = parseInt(parts[1], 10);
    else if (key === 'DOMAIN_MIN') min = parts.slice(1, 4).map(Number);
    else if (key === 'DOMAIN_MAX') max = parts.slice(1, 4).map(Number);
    else if (key === 'LUT_3D_INPUT_RANGE' || key === 'LUT_1D_INPUT_RANGE') {
      min = [+parts[1], +parts[1], +parts[1]];
      max = [+parts[2], +parts[2], +parts[2]];
    } else if (/^[-+.\d]/.test(parts[0]) && parts.length >= 3) vals.push(+parts[0], +parts[1], +parts[2]);
  }
  if (size3) {
    if (size3 < 2 || size3 > 256) throw new Error(`LUT_3D_SIZE 값이 올바르지 않습니다: ${size3}`);
    if (vals.length < size3 ** 3 * 3) throw new Error(`LUT 데이터가 부족합니다 (${vals.length / 3} / ${size3 ** 3})`);
    return { title, size: size3, min, max, data: Float32Array.from(vals.slice(0, size3 ** 3 * 3)) };
  }
  if (size1) {
    if (vals.length < size1 * 3) throw new Error('1D LUT 데이터가 부족합니다');
    // expand to a 33^3 table (r fastest, as in .cube files)
    const n = 33;
    const data = new Float32Array(n * n * n * 3);
    const sample = (ch, x) => {
      const f = Math.max(0, Math.min(1, (x - min[ch]) / (max[ch] - min[ch] || 1))) * (size1 - 1);
      const i = Math.floor(f), j = Math.min(size1 - 1, i + 1), w = f - i;
      return vals[i * 3 + ch] * (1 - w) + vals[j * 3 + ch] * w;
    };
    let o = 0;
    for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
      data[o++] = sample(0, min[0] + ((max[0] - min[0]) * r) / (n - 1));
      data[o++] = sample(1, min[1] + ((max[1] - min[1]) * g) / (n - 1));
      data[o++] = sample(2, min[2] + ((max[2] - min[2]) * b) / (n - 1));
    }
    return { title, size: n, min, max, data };
  }
  throw new Error('LUT_3D_SIZE 또는 LUT_1D_SIZE가 없습니다. .cube 파일이 맞는지 확인하세요');
}

function loadLut(file) {
  if (!file) throw new Error('LUT 파일 경로가 필요합니다');
  if (!/\.cube$/i.test(file)) throw new Error('.cube 형식의 LUT만 지원합니다');
  if (!fs.existsSync(file)) throw new Error(`LUT 파일이 없습니다: ${file}`);
  const st = fs.statSync(file);
  const c = cache.get(file);
  if (c && c.mtime === st.mtimeMs) return c.lut;
  const lut = parseCube(fs.readFileSync(file, 'utf8'));
  cache.set(file, { mtime: st.mtimeMs, lut });
  return lut;
}

module.exports = { parseCube, loadLut };
