// Prints only aggregate results, never file names or access keys.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const hashPattern = /^[0-9a-f]{64}$/;

export async function verifyData(database, blobs) {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all();
    if (!integrity.length || integrity.some(row => row.integrity_check !== 'ok')) throw new Error('SQLite integrity failure');
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('SQLite foreign key failure');
    const rootInfo = await fs.promises.lstat(blobs);
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) throw new Error('Unsafe blob directory');
    const root = await fs.promises.realpath(blobs);
    const verified = new Map();
    const verifyBlob = async (hash, expectedSize) => {
      if (typeof hash !== 'string' || !hashPattern.test(hash)) throw new Error('Invalid blob reference');
      if (expectedSize !== undefined && (!Number.isSafeInteger(expectedSize) || expectedSize < 0)) throw new Error('Invalid blob size');
      if (!verified.has(hash)) {
        const target = path.join(root, hash);
        const info = await fs.promises.lstat(target);
        if (info.isSymbolicLink() || !info.isFile() || path.dirname(await fs.promises.realpath(target)) !== root) throw new Error('Unsafe blob entry');
        const sha = crypto.createHash('sha256');
        let size = 0;
        for await (const chunk of fs.createReadStream(target)) { sha.update(chunk); size += chunk.length; }
        if (sha.digest('hex') !== hash) throw new Error('Blob integrity failure');
        verified.set(hash, size);
      }
      if (expectedSize !== undefined && verified.get(hash) !== expectedSize) throw new Error('Blob size failure');
    };
    const files = db.prepare('SELECT blob,size,deleted,folder FROM files').all();
    for (const row of files) await verifyBlob(row.blob, row.size);
    let historyRefs = 0;
    const inspectHistory = async value => {
      if (!value || typeof value !== 'object') return;
      if (!Array.isArray(value) && Object.hasOwn(value, 'blob')) {
        historyRefs++;
        await verifyBlob(value.blob, Object.hasOwn(value, 'size') ? value.size : undefined);
      }
      for (const child of Object.values(value)) await inspectHistory(child);
    };
    for (const row of db.prepare('SELECT detail FROM revisions').iterate()) {
      let detail;
      try { detail = JSON.parse(row.detail); } catch { throw new Error('Invalid revision JSON'); }
      await inspectHistory(detail);
    }
    // The immutable store is flat; even unreachable entries must be valid blobs.
    for (const entry of await fs.promises.readdir(root, { withFileTypes: true })) {
      if (!entry.isFile() || !hashPattern.test(entry.name)) throw new Error('Unsafe blob entry');
      await verifyBlob(entry.name);
    }
    const activeFolders = new Set(db.prepare('SELECT id FROM folders WHERE deleted=0').all().map(row => row.id));
    const activeFiles = files.filter(row => !row.deleted && activeFolders.has(row.folder));
    return {
      integrity: 'ok', files: activeFiles.length,
      bytes: activeFiles.reduce((sum, row) => sum + row.size, 0), folders: activeFolders.size,
      allBlobCount: verified.size, historyRefs, deletedRows: files.filter(row => row.deleted).length,
      allFileRows: files.length,
    };
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [database, blobs] = process.argv.slice(2);
  try {
    if (!database || !blobs) throw new Error('Pass database and blob directory');
    console.log(JSON.stringify(await verifyData(database, blobs)));
  } catch {
    // Filesystem/SQLite errors may contain private paths or values.
    console.error('Backup verification failed');
    process.exitCode = 1;
  }
}
