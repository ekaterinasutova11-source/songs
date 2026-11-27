import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { verifyData } from '../migration/verify-data.mjs';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'songs-restore-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const blobs = path.join(directory, 'blobs'); fs.mkdirSync(blobs);
  const database = path.join(directory, 'songs.sqlite');
  const db = new DatabaseSync(database);
  db.exec(`CREATE TABLE folders(id TEXT PRIMARY KEY,deleted INTEGER DEFAULT 0,archived_at TEXT);
    CREATE TABLE files(folder TEXT REFERENCES folders(id),name TEXT,blob TEXT,size INTEGER,deleted INTEGER DEFAULT 0);
    CREATE TABLE revisions(detail TEXT);
    INSERT INTO folders VALUES('live',0,NULL),('archive',0,'2026-10-01'),('removed',1,NULL);`);
  const put = value => { const bytes = Buffer.from(value), hash = crypto.createHash('sha256').update(bytes).digest('hex'); fs.writeFileSync(path.join(blobs, hash), bytes); return { blob: hash, size: bytes.length }; };
  const add = (folder, name, value, deleted = 0) => { const blob = put(value); db.prepare('INSERT INTO files VALUES(?,?,?,?,?)').run(folder, name, blob.blob, blob.size, deleted); return blob; };
  const current = add('live', 'current', 'current');
  const archived = add('archive', 'archived', 'archive');
  const deleted = add('live', 'deleted', 'deleted', 1);
  const removed = add('removed', 'removed', 'removed-folder');
  const historical = put('old-version');
  db.prepare('INSERT INTO revisions VALUES(?)').run(JSON.stringify({ nested: [{ previous: historical }, { previous: current }] }));
  const unreferenced = put('unreferenced');
  db.close();
  return { directory, blobs, database, current, archived, deleted, removed, historical, unreferenced };
}

test('a complete copied restore verifies current, archived, deleted, history and unreferenced data', async t => {
  const f = fixture(t);
  const restored = fs.mkdtempSync(path.join(os.tmpdir(), 'songs-restored-'));
  t.after(() => fs.rmSync(restored, { recursive: true, force: true }));
  fs.cpSync(f.directory, restored, { recursive: true });
  assert.deepEqual(await verifyData(path.join(restored, 'songs.sqlite'), path.join(restored, 'blobs')), {
    integrity: 'ok', files: 2, bytes: f.current.size + f.archived.size, folders: 2,
    allBlobCount: 6, historyRefs: 2, deletedRows: 1, allFileRows: 4,
  });
});

for (const state of ['missing', 'corrupt']) test(`a ${state} historical-only version fails verification`, async t => {
  const f = fixture(t), target = path.join(f.blobs, f.historical.blob);
  if (state === 'missing') fs.unlinkSync(target); else fs.writeFileSync(target, 'bad-version');
  await assert.rejects(verifyData(f.database, f.blobs));
});

for (const kind of ['archived', 'deleted', 'removed', 'unreferenced']) test(`corruption in ${kind} data cannot hide behind active-file counts`, async t => {
  const f = fixture(t); fs.writeFileSync(path.join(f.blobs, f[kind].blob), 'corrupt');
  await assert.rejects(verifyData(f.database, f.blobs), /Blob integrity failure/);
});

test('foreign-key damage is rejected even when SQLite page integrity is valid', async t => {
  const f = fixture(t), db = new DatabaseSync(f.database); db.exec("PRAGMA foreign_keys=OFF; UPDATE files SET folder='orphan' WHERE name='current'"); db.close();
  await assert.rejects(verifyData(f.database, f.blobs), /foreign key/);
});

test('historical size is checked even when the same SHA was already read as a current file', async t => {
  const f = fixture(t), db = new DatabaseSync(f.database);
  db.prepare('INSERT INTO revisions VALUES(?)').run(JSON.stringify({ previous: { blob: f.current.blob, size: f.current.size + 1 } })); db.close();
  await assert.rejects(verifyData(f.database, f.blobs), /Blob size failure/);
});

test('path traversal references, unexpected physical entries and directory links fail closed', async t => {
  const f = fixture(t), db = new DatabaseSync(f.database);
  db.prepare('INSERT INTO revisions VALUES(?)').run(JSON.stringify({ previous: { blob: '../private' } })); db.close();
  await assert.rejects(verifyData(f.database, f.blobs), /Invalid blob reference/);
  const db2 = new DatabaseSync(f.database); db2.exec('DELETE FROM revisions'); db2.close();
  fs.writeFileSync(path.join(f.blobs, 'unexpected-name'), 'private');
  await assert.rejects(verifyData(f.database, f.blobs), /Unsafe blob entry/);
  fs.unlinkSync(path.join(f.blobs, 'unexpected-name'));
  const link = path.join(f.directory, 'linked-blobs'); fs.symlinkSync(f.blobs, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(verifyData(f.database, link), /Unsafe blob directory/);
});

test('CLI reports only aggregates on success and no private path on failure', t => {
  const f = fixture(t), cli = path.resolve('migration/verify-data.mjs');
  const ok = spawnSync(process.execPath, [cli, f.database, f.blobs], { encoding: 'utf8' });
  assert.equal(ok.status, 0); assert.equal(JSON.parse(ok.stdout).allBlobCount, 6);
  fs.unlinkSync(path.join(f.blobs, f.historical.blob));
  const failed = spawnSync(process.execPath, [cli, f.database, f.blobs], { encoding: 'utf8' });
  assert.equal(failed.status, 1); assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /Backup verification failed/);
  assert.equal(failed.stderr.includes(f.directory), false); assert.equal(failed.stderr.includes(f.historical.blob), false);
});
