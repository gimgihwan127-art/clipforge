// OpenFX worker: runs in an Electron utility process so that a misbehaving plugin cannot crash the editor.
// Protocol (parentPort messages): {id, op, args} -> {id, ok, result | error}
const addonPath = process.argv[2];
let host = null;
let loadError = null;
try {
  host = require(addonPath);
} catch (e) {
  loadError = e.message;
}

const instances = new Map(); // key -> {id, binary, index}

function instanceFor(key, binary, index) {
  let inst = instances.get(key);
  if (inst && inst.binary === binary && inst.index === index) return inst.id;
  if (inst) {
    try { host.destroyInstance(inst.id); } catch (_) {}
  }
  const id = host.createInstance(binary, index);
  instances.set(key, { id, binary, index });
  return id;
}

const ops = {
  ping: () => ({ ok: !!host, error: loadError }),
  scanBinary: ({ binary }) => {
    const list = host.listPlugins(binary);
    return list.map((p) => {
      if (p.api !== 'OfxImageEffectPluginAPI') return { ...p, error: '이미지 이펙트 플러그인이 아닙니다' };
      try {
        return { ...p, ...host.describePlugin(binary, p.index) };
      } catch (e) {
        return { ...p, error: e.message };
      }
    });
  },
  render: ({ key, binary, index, time, width, height, fps, params, data }) => {
    const id = instanceFor(key, binary, index);
    const r = host.render(id, { time, width, height, fps, params, data });
    return { data: new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength), message: r.message };
  },
  release: ({ keys }) => {
    for (const k of keys || [...instances.keys()]) {
      const inst = instances.get(k);
      if (!inst) continue;
      try { host.destroyInstance(inst.id); } catch (_) {}
      instances.delete(k);
    }
    return true;
  },
};

process.parentPort.on('message', (e) => {
  const { id, op, args } = e.data || {};
  try {
    if (!host && op !== 'ping') throw new Error(`OpenFX 호스트 모듈을 불러오지 못했습니다: ${loadError}`);
    const fn = ops[op];
    if (!fn) throw new Error(`unknown op ${op}`);
    process.parentPort.postMessage({ id, ok: true, result: fn(args || {}) });
  } catch (err) {
    process.parentPort.postMessage({ id, ok: false, error: err.message || String(err) });
  }
});
