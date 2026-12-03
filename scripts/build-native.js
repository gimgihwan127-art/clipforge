// Builds the OpenFX host addon (native/ofxhost). Node-API is ABI-stable, so the same binary works inside Electron.
// Locally a missing C++ toolchain only disables OpenFX support; on CI (CI=true) it is a hard error.
const { spawnSync } = require('child_process');
const path = require('path');

const gyp = require.resolve('node-gyp/bin/node-gyp.js');
const dir = path.join(__dirname, '..', 'native', 'ofxhost');
const extra = process.env.CLIPFORGE_NODEDIR ? [`--nodedir=${process.env.CLIPFORGE_NODEDIR}`] : [];
const r = spawnSync(process.execPath, [gyp, 'rebuild', `--directory=${dir}`, ...extra], { stdio: 'inherit' });
if (r.status !== 0) {
  const msg = 'OpenFX 호스트(native/ofxhost) 빌드에 실패했습니다. OpenFX 플러그인 지원 없이 계속합니다.';
  if (process.env.CI) {
    console.error(msg);
    process.exit(1);
  }
  console.warn('\n[warn] ' + msg + '\n');
}
