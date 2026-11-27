import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import http from 'node:http';
import { createPreviewServer } from '../server.js';

async function setup(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'songs-preview-'));
  const root = path.join(parent, 'site'); await fs.mkdir(root);
  await fs.mkdir(path.join(root, 'secrets'));
  await fs.writeFile(path.join(root, 'secrets', 'teacher.env'), 'SYNTHETIC_ONLY=never-public');
  await fs.writeFile(path.join(root, 'index.html'), '<p>Public</p>');
  await fs.writeFile(path.join(root, 'server.js'), 'private source');
  await fs.mkdir(path.join(root, 'assets', 'fonts'), { recursive: true });
  await fs.writeFile(path.join(root, 'assets', 'fonts', 'fonts.css'), 'body{}');
  const calls = [];
  const server = createPreviewServer({ rootDirectory: root, handler: async request => {
    calls.push(request); return { statusCode: 200, headers: {}, body: '{"ok":true}' };
  } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); await fs.rm(parent, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { root, parent, calls, base };
}

test('preview serves only explicit public files, never mixed-case secrets or sources', async t => {
  const {base} = await setup(t);
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal((await fetch(base + '/assets/fonts/fonts.css')).status, 200);
  for (const route of ['/secrets/teacher.env', '/SeCrEtS/teacher.env', '/%53ecrets/teacher.env', '/server.js', '/package.json', '/outputs/report.json', '/mobile/pubspec.yaml', '/.git/config', '/assets/fonts/../../secrets/teacher.env', '/assets/fonts/%5c..%5c..%5csecrets%5cteacher.env']) {
    const response = await fetch(base + route);
    assert.equal(response.status, 403, route);
    assert.ok(!(await response.text()).includes('SYNTHETIC_ONLY'));
  }
  assert.equal((await fetch(base + '/%zz')).status, 400);
  assert.equal((await fetch(base + '/', { method: 'HEAD' })).status, 200);
});

test('preview rejects an allowed asset symlink escaping its root', async t => {
  const {base,root,parent} = await setup(t);
  const outside = path.join(parent, 'outside'); await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'private.css'), 'SYNTHETIC_ONLY');
  await fs.symlink(outside, path.join(root, 'assets', 'brand'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await fetch(base + '/assets/brand/private.css')).status, 403);
});

test('preview rejects a public-looking symlink to a private directory inside the root', async t => {
  const {base,root} = await setup(t);
  await fs.writeFile(path.join(root, 'secrets', 'leak.css'), 'SYNTHETIC_ONLY');
  await fs.symlink(path.join(root, 'secrets'), path.join(root, 'assets', 'brand'), process.platform === 'win32' ? 'junction' : 'dir');
  const response = await fetch(base + '/assets/brand/leak.css');
  assert.equal(response.status,403);
  assert.ok(!(await response.text()).includes('SYNTHETIC_ONLY'));
});

test('preview protects local API from hostile origins, DNS rebinding and oversized bodies', async t => {
  const {base,calls} = await setup(t);
  assert.equal((await fetch(base + '/api', { method:'POST', body:'{}', headers:{Origin:'https://attacker.invalid'} })).status,403);
  const rebinding = await new Promise((resolve,reject) => {
    http.get(base+'/', {headers:{Host:'attacker.invalid'}}, r => { r.resume();resolve(r.statusCode); }).on('error',reject);
  });
  assert.equal(rebinding,403);
  assert.equal((await fetch(base + '/api', { method:'POST', body:'x'.repeat(2097153) })).status,413);
  assert.equal(calls.length,0);
  assert.equal((await fetch(base + '/api', { method:'POST', body:'{}', headers:{Origin:base} })).status,200);
  assert.equal(calls.length,1);
});
