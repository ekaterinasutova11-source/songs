// Selectel storage: SQLite transactions reference immutable, SHA-256 addressed blobs.
// No source credentials or pupil keys belong in the repository.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const META_NAME = 'Данные сайта (не удалять).json';
export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; if(code)this.code=code; }
}
export function cleanName(value) {
  const name = String(value ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name || name === '.' || name === '..' || name.length > 150) throw new HttpError(400, 'Некорректное имя');
  return name;
}
export const digest = value => crypto.createHash('sha256').update(value).digest('hex');
export function existingName(value) {
  if (typeof value !== 'string' || !value || value === '.' || value === '..' || /[\\/\u0000-\u001f]/.test(value) || value.length > 255) throw new HttpError(400, 'Некорректное имя файла');
  return value;
}
export const newKey = () => crypto.randomBytes(24).toString('base64url');
const transliteration = {а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'kh',ц:'ts',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya'};
export function spaceSlug(folder) {
  const title = [...folder.name.toLowerCase()].map(c => transliteration[c] ?? c).join('').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,65) || 'space';
  return `${title}-${digest(folder.id).slice(0,8)}`;
}
export class Store {
  constructor(directory) {
    this.directory = path.resolve(directory);
    for (const dir of ['', 'blobs', 'tmp']) fs.mkdirSync(path.join(this.directory, dir), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(this.directory, 'songs.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY,name TEXT NOT NULL,key TEXT NOT NULL UNIQUE,deleted INTEGER NOT NULL DEFAULT 0);
      CREATE UNIQUE INDEX IF NOT EXISTS active_folder_names ON folders(name) WHERE deleted=0;
      CREATE TABLE IF NOT EXISTS files(folder TEXT NOT NULL REFERENCES folders(id),name TEXT NOT NULL,blob TEXT NOT NULL,size INTEGER NOT NULL,modified TEXT NOT NULL,deleted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(folder,name));
      CREATE TABLE IF NOT EXISTS revisions(id INTEGER PRIMARY KEY,at TEXT NOT NULL,action TEXT NOT NULL,detail TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS used_uploads(nonce TEXT PRIMARY KEY,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY,value TEXT NOT NULL);`);
    // Additive migration preserves existing pupil IDs, keys, files and backups.
    this.transaction(() => {
      const uploads = new Set(this.db.prepare('PRAGMA table_info(used_uploads)').all().map(c => c.name));
      for (const [name, definition] of Object.entries({principal:"TEXT NOT NULL DEFAULT ''",started:'INTEGER NOT NULL DEFAULT 0',bytes:'INTEGER NOT NULL DEFAULT 0',active:'INTEGER NOT NULL DEFAULT 0'})) {
        if (!uploads.has(name)) this.db.exec(`ALTER TABLE used_uploads ADD COLUMN ${name} ${definition}`);
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS upload_window ON used_uploads(started,principal)');
      const columns = new Set(this.db.prepare('PRAGMA table_info(folders)').all().map(c => c.name));
      if (!columns.has('archived_at')) this.db.exec('ALTER TABLE folders ADD COLUMN archived_at TEXT');
      if (!columns.has('access_version')) this.db.exec('ALTER TABLE folders ADD COLUMN access_version INTEGER NOT NULL DEFAULT 0');
      if (!columns.has('kind')) this.db.exec("ALTER TABLE folders ADD COLUMN kind TEXT NOT NULL DEFAULT 'individual'");
      this.db.exec(`CREATE TABLE IF NOT EXISTS space_memberships(
        space TEXT NOT NULL REFERENCES folders(id),member TEXT NOT NULL REFERENCES folders(id),
        PRIMARY KEY(space,member),CHECK(space<>member));`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS folder_aliases(alias TEXT PRIMARY KEY,folder TEXT NOT NULL REFERENCES folders(id),active INTEGER NOT NULL DEFAULT 1);
        CREATE INDEX IF NOT EXISTS aliases_folder ON folder_aliases(folder);
        CREATE TABLE IF NOT EXISTS user_preferences(principal TEXT PRIMARY KEY,reading_font TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS user_song_order(principal TEXT NOT NULL,folder TEXT NOT NULL REFERENCES folders(id),song_order TEXT NOT NULL,PRIMARY KEY(principal,folder));`);
      for (const folder of this.folders({includeArchived:true})) this.ensureAlias(folder);
    });
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  claimUpload(payload, bytes, limits) {
    this.transaction(() => {
      const now = Date.now(), cutoff = now - limits.windowMs, activeSince=now-limits.activeLeaseMs;
      this.db.prepare('DELETE FROM used_uploads WHERE expires<? AND started<?').run(now,Math.min(now-2*86400000,cutoff,activeSince));
      if (this.db.prepare('SELECT 1 FROM used_uploads WHERE nonce=?').get(payload.nonce)) throw new HttpError(409,'Загрузка уже выполнена. Получите новое разрешение');
      const active=this.db.prepare('SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN principal=? THEN 1 ELSE 0 END),0) AS own FROM used_uploads WHERE active=1 AND started>?').get(payload.principal,activeSince);
      const rows=this.db.prepare('SELECT principal,bytes FROM used_uploads WHERE started>=?').all(cutoff);
      const own=rows.filter(row=>row.principal===payload.principal);
      const daily=this.db.prepare('SELECT COUNT(*) AS requests,COALESCE(SUM(bytes),0) AS bytes FROM used_uploads WHERE principal=? AND started>=?').get(payload.principal,now-86400000);
      if(daily.requests>=(limits.principalDayRequests??200)||daily.bytes+bytes>(limits.principalDayBytes??8589934592))throw new HttpError(429,'Дневной лимит загрузки исчерпан','UPLOAD_DAY');
      if (active.total>=limits.globalConcurrent || active.own>=limits.principalConcurrent) throw new HttpError(429,'Слишком много одновременных загрузок. Повторите позже');
      if (rows.length>=limits.globalRequests || own.length>=limits.principalRequests || rows.reduce((sum,row)=>sum+row.bytes,0)+bytes>limits.globalBytes || own.reduce((sum,row)=>sum+row.bytes,0)+bytes>limits.principalBytes) throw new HttpError(429,'Достигнут лимит загрузок за час. Повторите позже');
      this.db.prepare('INSERT INTO used_uploads(nonce,expires,principal,started,bytes,active) VALUES(?,?,?,?,?,1)').run(payload.nonce,payload.expires,payload.principal,now,bytes);
    });
  }
  audit(action, detail) {
    this.db.prepare('INSERT INTO revisions(at,action,detail) VALUES(?,?,?)').run(new Date().toISOString(), action, JSON.stringify(detail));
  }
  blobPath(hash) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('Invalid blob hash');
    return path.join(this.directory, 'blobs', hash);
  }
  putBytes(bytes) {
    const hash = digest(bytes), target = this.blobPath(hash);
    if (!fs.existsSync(target)) {
      const temp = path.join(this.directory, 'tmp', crypto.randomUUID());
      fs.writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, target);
    }
    return { blob: hash, size: bytes.length };
  }
  async putFile(source) {
    const temp=path.join(this.directory,'tmp',crypto.randomUUID()), sha=crypto.createHash('sha256');let size=0;
    try {
      await pipeline(fs.createReadStream(source),new Transform({transform(chunk,_,done){sha.update(chunk);size+=chunk.length;done(null,chunk);}}),fs.createWriteStream(temp,{flags:'wx',mode:0o600}));
      const blob=sha.digest('hex');await fsp.rename(temp,this.blobPath(blob));return {blob,size};
    }finally{await fsp.rm(temp,{force:true}).catch(()=>{});}
  }
  folders({ includeArchived = false } = {}) {
    return this.db.prepare(`SELECT * FROM folders WHERE deleted=0${includeArchived ? '' : ' AND archived_at IS NULL'} ORDER BY name`).all();
  }
  folder(id) {
    const item = this.db.prepare('SELECT * FROM folders WHERE id=? AND deleted=0').get(id);
    if (!item) throw new HttpError(403, 'Нет доступа к этой папке');
    return item;
  }
  ensureAlias(folder) {
    const alias = spaceSlug(folder);
    if(this.db.prepare('SELECT active FROM folder_aliases WHERE alias=? AND folder=?').get(alias,folder.id)?.active===1)return alias;
    this.db.prepare('UPDATE folder_aliases SET active=0 WHERE folder=? AND alias<>?').run(folder.id,alias);
    this.db.prepare('INSERT INTO folder_aliases(alias,folder,active) VALUES(?,?,1) ON CONFLICT(alias) DO UPDATE SET active=1').run(alias,folder.id);
    return alias;
  }
  aliases(folder) {
    const alias = this.ensureAlias(folder);
    return {alias, aliases:this.db.prepare('SELECT alias FROM folder_aliases WHERE folder=? ORDER BY alias').all(folder.id).map(row=>row.alias)};
  }
  preferences(principal) { return {readingFont:this.db.prepare('SELECT reading_font FROM user_preferences WHERE principal=?').get(principal)?.reading_font || 'modern'}; }
  songOrder(principal,folder) {
    const raw=this.db.prepare('SELECT song_order FROM user_song_order WHERE principal=? AND folder=?').get(principal,folder)?.song_order;
    return raw ? JSON.parse(raw) : [];
  }
  saveSongOrder(principal,folder,order) {
    this.db.prepare('INSERT INTO user_song_order(principal,folder,song_order) VALUES(?,?,?) ON CONFLICT(principal,folder) DO UPDATE SET song_order=excluded.song_order').run(principal,folder,JSON.stringify(order));
    return order;
  }
  savePreferences(principal, font) {
    if (!['modern','garden','book','clear','spacious','times','mono','rounded'].includes(font)) throw new HttpError(400,'Неизвестный шрифт чтения');
    this.db.prepare('INSERT INTO user_preferences(principal,reading_font) VALUES(?,?) ON CONFLICT(principal) DO UPDATE SET reading_font=excluded.reading_font').run(principal,font);
    return this.preferences(principal);
  }
  members(space) {
    return this.db.prepare('SELECT member FROM space_memberships WHERE space=? ORDER BY member').all(space).map(row => row.member);
  }
  canReadSpace(member, space) {
    const principal=this.db.prepare('SELECT kind,archived_at,deleted FROM folders WHERE id=?').get(member);
    if(!principal || principal.kind!=='individual' || principal.archived_at || principal.deleted)return false;
    if (member === space) return true;
    return !!this.db.prepare(`SELECT 1 FROM space_memberships m JOIN folders f ON f.id=m.space
      WHERE m.member=? AND m.space=? AND f.deleted=0 AND f.archived_at IS NULL AND f.kind IN ('duet','ensemble')`).get(member, space);
  }
  accessibleSpaces(member) {
    return this.folders().filter(folder => this.canReadSpace(member, folder.id));
  }
  setMembers(space, kind, members) {
    if (!['duet','ensemble'].includes(kind) || !Array.isArray(members) || members.length > 100 ||
      members.some(id => typeof id !== 'string') || new Set(members).size !== members.length) throw new HttpError(400, 'Некорректные участники');
    const target = this.folder(space);
    for (const id of members) {
      const member = this.folder(id);
      if (id === space || member.kind !== 'individual') throw new HttpError(400, 'Участником должен быть отдельный ученик');
    }
    const before = this.members(space), next = new Set(members), previous = new Set(before);
    // Converting a principal which already joins another space into a group
    // would make indirect access ambiguous; keep membership strictly direct.
    if (this.db.prepare('SELECT 1 FROM space_memberships WHERE member=?').get(space)) throw new HttpError(400, 'Это пространство уже является участником группы');
    this.audit('space-members', {space, kind, previousKind: target.kind, before, members});
    this.db.prepare('UPDATE folders SET kind=? WHERE id=?').run(kind, space);
    this.db.prepare('DELETE FROM space_memberships WHERE space=?').run(space);
    for (const member of members) this.db.prepare('INSERT INTO space_memberships(space,member) VALUES(?,?)').run(space, member);
    // A formerly inherited group must not survive through an old explicit
    // account grant; unrelated group-only accounts keep their direct access.
    if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_space_bindings'").get()){
      const excluded=before.filter(id=>!next.has(id));
      for(const id of excluded){
        const affected=this.db.prepare('SELECT account FROM account_space_bindings WHERE folder=?').all(id);
        for(const {account} of affected){
          const retained=this.db.prepare("SELECT b.folder FROM account_space_bindings b JOIN folders f ON f.id=b.folder JOIN space_memberships m ON m.member=b.folder WHERE b.account=? AND m.space=? AND f.deleted=0 AND f.archived_at IS NULL AND f.kind='individual'").get(account,space);
          if(!retained)this.db.prepare('DELETE FROM account_space_bindings WHERE account=? AND folder=?').run(account,space);
        }
      }
    }
    for (const id of new Set([...before, ...members])) {
      if (previous.has(id) !== next.has(id)) {
        this.db.prepare('UPDATE folders SET access_version=access_version+1 WHERE id=?').run(id);
        if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts'").get())this.db.prepare('UPDATE accounts SET access_version=access_version+1 WHERE id IN (SELECT account FROM account_space_bindings WHERE folder=?)').run(id);
      }
    }
  }
  file(folder, name) {
    const file = this.db.prepare('SELECT * FROM files WHERE folder=? AND name=? AND deleted=0').get(folder, existingName(name));
    if (!file) throw new HttpError(404, 'Файл не найден');
    return file;
  }
  saveFile(folder, name, value, overwrite = true, modified = new Date().toISOString()) {
    this.folder(folder); name = existingName(name);
    const old = this.db.prepare('SELECT * FROM files WHERE folder=? AND name=?').get(folder, name);
    if (old && !old.deleted && !overwrite) throw new HttpError(409, 'Файл с таким именем уже есть');
    this.audit('file-write', { folder, name, previous: old || null });
    this.db.prepare(`INSERT INTO files(folder,name,blob,size,modified,deleted) VALUES(?,?,?,?,?,0)
      ON CONFLICT(folder,name) DO UPDATE SET blob=excluded.blob,size=excluded.size,modified=excluded.modified,deleted=0`).run(folder,name,value.blob,value.size,modified);
  }
  meta(folder) {
    const row = this.db.prepare('SELECT blob FROM files WHERE folder=? AND name=? AND deleted=0').get(folder, META_NAME);
    if (!row) return { songs: {} };
    const meta = JSON.parse(fs.readFileSync(this.blobPath(row.blob), 'utf8'));
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || !meta.songs || typeof meta.songs !== 'object' || Array.isArray(meta.songs)) throw new HttpError(503, 'Метаданные повреждены');
    return meta;
  }
  saveMeta(folder, meta) { this.saveFile(folder, META_NAME, this.putBytes(Buffer.from(JSON.stringify(meta, null, 1)))); }
  folderData(folder) {
    const files = this.db.prepare('SELECT name,size,modified FROM files WHERE folder=? AND deleted=0 AND name<>? ORDER BY name').all(folder, META_NAME);
    return { files, meta: this.meta(folder).songs };
  }
  close() { this.db.close(); }
}

export function cleanPatch(patch = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HttpError(400, 'Некорректные метаданные');
  const out = {};
  for (const [key, limit] of Object.entries({ impulse: 40, notes: 5000, translation: 50000, author:200 })) {
    if (patch[key] === undefined) continue;
    if(key==='author' && patch[key]!=null && typeof patch[key]!=='string')throw new HttpError(400,'Автор должен быть текстом');
    let value = String(patch[key] ?? '');
    if(key==='author'){if(value.includes('\0'))throw new HttpError(400,'Некорректное имя автора');value=value.replace(/\s+/g,' ').trim();}
    if (key === 'impulse') {
      value = value.replace(/\s+/g, ' ').trim();
      if (value.split(' ').filter(Boolean).length > 2) throw new HttpError(400, 'Импульс — не больше двух слов');
    }
    if (value.length > limit) throw new HttpError(400, 'Слишком длинный текст');
    out[key] = value;
  }
  if (patch.tempo && typeof patch.tempo === 'object') {
    out.tempo = Object.create(null);
    for (const [file, t] of Object.entries(patch.tempo)) {
      const name = cleanName(file);
      if (!t || !Number.isFinite(+t.bpm) || +t.bpm <= 20 || +t.bpm >= 400) { out.tempo[name] = null; continue; }
      const value = { bpm: Math.round(+t.bpm * 1000) / 1000, offset: Number.isFinite(+t.offset) ? Math.round(+t.offset * 1000) / 1000 : 0 };
      if (typeof t.beats === 'string' && /^-?\d+(,-?\d+)*$/.test(t.beats) && t.beats.length < 20000) value.beats = t.beats;
      if (t.manual) value.manual = true;
      out.tempo[name] = value;
    }
  }
  if(patch.tonality!==undefined){
    if(!patch.tonality||typeof patch.tonality!=='object'||Array.isArray(patch.tonality)||Object.keys(patch.tonality).length>300)throw new HttpError(400,'Некорректная тональность');
    out.tonality=Object.create(null);
    for(const [file,value]of Object.entries(patch.tonality)){
      const name=cleanName(file);
      if(value===null){out.tonality[name]=null;continue;}
      if(!value||!Number.isInteger(value.tonic)||value.tonic<0||value.tonic>11||!['major','minor'].includes(value.mode))throw new HttpError(400,'Выберите тональность и лад');
      out.tonality[name]={tonic:value.tonic,mode:value.mode,confirmed:true};
    }
  }
  return out;
}
