// Local HTTP server (127.0.0.1 only).
//  - /api/<command>   : JSON command API used by the MCP bridge (token protected)
//  - /media/<mediaId> : range-enabled media streaming for the renderer (token protected)
//  - /cache?f=<name>  : thumbnails / waveform images
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
};

function configDir() {
  const d = path.join(os.homedir(), '.clipforge');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function streamFile(req, res, file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    res.writeHead(404).end();
    return;
  }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' };
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (range) {
    let start = range[1] ? parseInt(range[1], 10) : 0;
    let end = range[2] ? parseInt(range[2], 10) : stat.size - 1;
    if (!range[1] && range[2]) {
      start = stat.size - parseInt(range[2], 10);
      end = stat.size - 1;
    }
    end = Math.min(end, stat.size - 1);
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
      return;
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }
}

function startServer({ dispatch, getMediaPath, cacheDir }) {
  const token = crypto.randomBytes(24).toString('hex');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (url.pathname.startsWith('/media/')) {
        if (url.searchParams.get('token') !== token) return res.writeHead(403).end();
        const file = getMediaPath(decodeURIComponent(url.pathname.slice(7)));
        if (!file) return res.writeHead(404).end();
        return streamFile(req, res, file);
      }
      if (url.pathname === '/cache') {
        if (url.searchParams.get('token') !== token) return res.writeHead(403).end();
        const name = path.basename(url.searchParams.get('f') || '');
        return streamFile(req, res, path.join(cacheDir(), name));
      }
      if (url.pathname.startsWith('/api/')) {
        // Browsers can't send this header cross-origin without a preflight we never approve -> no CSRF.
        if (req.headers.authorization !== `Bearer ${token}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
        }
        const name = url.pathname.slice(5);
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 50e6) throw new Error('요청이 너무 큽니다');
        }
        const args = body ? JSON.parse(body) : {};
        let out;
        try {
          out = { ok: true, result: await dispatch(name, args, 'claude') };
        } catch (e) {
          out = { ok: false, error: e.message || String(e) };
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(out));
      }
      res.writeHead(404).end();
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: String(e.message || e) }));
    }
  });

  return new Promise((resolve, reject) => {
    let port = 47821;
    const tryListen = () => {
      server.once('error', (e) => {
        if (e.code === 'EADDRINUSE' && port < 47900) {
          port++;
          tryListen();
        } else reject(e);
      });
      server.listen(port, '127.0.0.1', () => {
        const info = { port, token, pid: process.pid, startedAt: new Date().toISOString() };
        const file = path.join(configDir(), 'server.json');
        fs.writeFileSync(file, JSON.stringify(info, null, 2), { mode: 0o600 });
        resolve({ server, port, token, infoFile: file });
      });
    };
    tryListen();
  });
}

module.exports = { startServer, configDir };
