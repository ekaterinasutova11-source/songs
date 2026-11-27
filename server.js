// Local preview only: credentials, sources and backups are never public assets.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicFiles = new Set([
  'index.html', 'domain-redirect.html', 'domain-transition.js', 'api.js',
  'app.js', 'account-auth.js', 'auth-app.html', 'auth-app.js', 'appearance.js', 'audio-tools.js', 'config.js', 'garden.css', 'layout.css', 'lyric-follow.js', 'track-analysis.js', 'music-analysis.js',
  'interface-scale.js', 'lyrics.js', 'media.js', 'metronome.js', 'navigation.js',
  'parse.js', 'player-progress.js', 'reserve.js', 'selection-menu.js',
  'service-url.js', 'style.css', 'tempo.js', 'timing-editor.js', 'waveform.js',
]);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain' };
const publicAsset = /^assets\/(fonts|brand)\/[A-Za-z0-9_.-]+\.(?:css|woff2?|ttf|svg|png|txt)$/;

function within(rootDirectory, candidate) {
  const relative = path.relative(rootDirectory, candidate);
  return relative !== '' && !path.isAbsolute(relative) &&
    relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

export function createPreviewServer({ rootDirectory = root, handler } = {}) {
  return http.createServer(async (req, res) => {
    const end = (status, message = '') => { if (!res.writableEnded) res.writeHead(status).end(message); };
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    try {
      const authority = new URL(`http://${req.headers.host || ''}`);
      if (!['localhost', '127.0.0.1'].includes(authority.hostname) ||
          authority.username || authority.password || authority.pathname !== '/') return end(403);
      const origin = req.headers.origin;
      if (origin && ![`http://localhost:${authority.port}`, `http://127.0.0.1:${authority.port}`].includes(origin)) return end(403);
      let urlPath;
      try { urlPath = decodeURIComponent(new URL(req.url, authority).pathname); }
      catch { return end(400, 'Invalid path'); }
      if (urlPath.includes('\\') || urlPath.includes('\0')) return end(403);
      if (urlPath === '/api') {
        if (req.method !== 'POST' || !handler) return end(405);
        let length = 0; const chunks = [];
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 2097152) return end(413);
          chunks.push(chunk);
        }
        const out = await handler({ httpMethod: req.method, headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(out.statusCode, out.headers).end(out.body);
        return;
      }
      if (!['GET', 'HEAD'].includes(req.method)) return end(405);
      const name = urlPath === '/' ? 'index.html' : urlPath.slice(1);
      if (!publicFiles.has(name) && !publicAsset.test(name)) return end(403);
      const actualRoot = await fs.realpath(rootDirectory);
      const actualFile = await fs.realpath(path.resolve(rootDirectory, name));
      if (!within(actualRoot, actualFile)) return end(403);
      const actualName = path.relative(actualRoot, actualFile).split(path.sep).join('/');
      if (!publicFiles.has(actualName) && !publicAsset.test(actualName)) return end(403);
      const data = await fs.readFile(actualFile);
      res.writeHead(200, { 'Content-Type': types[path.extname(name)] || 'application/octet-stream',
        'Content-Length': data.length });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) {
      end(error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? 404 : 500, 'Not found');
    }
  });
}

async function main() {
  const { FUNCTION_URL } = await import('./config.js');
  async function loadEnv(file) {
    try {
      for (const line of (await fs.readFile(path.join(root, 'secrets', file), 'utf8')).split(/\r?\n/)) {
        const match = line.match(/^([A-Z_]+)=(.*)$/);
        if (match) process.env[match[1]] ??= match[2].trim();
      }
    } catch { /* no local credentials: API remains unavailable */ }
  }
  await loadEnv('yandex.env'); await loadEnv('teacher.env');
  process.env.DISK_TOKEN ??= process.env.YANDEX_DISK_TOKEN;
  process.env.ROOT ??= 'disk:/Песни для Notion';
  process.env.SETTINGS ??= 'disk:/Песни учеников — настройки (не удалять).json';
  if (FUNCTION_URL) process.env.SELECTEL_API_URL = FUNCTION_URL;
  const { handler } = await import('./backend/index.js');
  const port = Number(process.env.PORT) || 5173;
  createPreviewServer({ handler }).listen(port, '127.0.0.1', () => console.log(`Сайт открыт: http://localhost:${port}`));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
