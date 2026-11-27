import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../migration/server.mjs';
import { Store } from '../migration/local-store.mjs';

async function fixture(uploadLimits={}) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-secure-upload-'));
  const app=createApp({directory,teacherKey:'teacher',signingKey:'synthetic-secret',baseUrl:'http://localhost',readOnly:false,maxUpload:128,uploadLimits,rateLimits:false});
  for(const id of ['a','b'])app.store.db.prepare('INSERT INTO folders(id,name,key) VALUES(?,?,?)').run(id,id,'key-'+id);
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const call=async(action,params={},key='key-a')=>{const response=await fetch(base+'/api',{method:'POST',body:JSON.stringify({action,key,...params})});return {status:response.status,...await response.json()};};
  const ticket=async(name,params={},key='key-a')=>{const result=await call('uploadUrl',{folder:'a',name,...params},key);assert.equal(result.status,200);return base+new URL(result.href).pathname+new URL(result.href).search;};
  const blobs=()=>fs.readdirSync(path.join(directory,'blobs')).sort();
  const idle=async()=>{for(let i=0;i<200;i++){if(!app.store.db.prepare('SELECT 1 FROM used_uploads WHERE active=1').get())return;await new Promise(resolve=>setTimeout(resolve,5));}assert.fail('upload did not finish');};
  const held=async(url)=>{
    let done;
    const response=new Promise(resolve=>{done=resolve;});
    const req=http.request(url,{method:'PUT',headers:{'Content-Length':8}},res=>{res.resume();res.on('end',()=>done(res.statusCode));});req.on('error',()=>done('aborted'));req.write('a');
    for(let i=0;i<200;i++){if(app.store.db.prepare('SELECT 1 FROM used_uploads WHERE active=1').get())return {req,response};await new Promise(resolve=>setTimeout(resolve,5));}
    req.destroy();assert.fail('upload did not start');
  };
  const close=async()=>{app.server.closeAllConnections();await idle();await new Promise(resolve=>app.server.close(resolve));app.store.close();fs.rmSync(directory,{recursive:true,force:true});};
  return {...app,directory,call,ticket,blobs,idle,held,close};
}

test('replays and parallel PUTs never add blobs, conflicts preserve revisions and bytes',async()=>{
  const app=await fixture();
  try {
    const url=await app.ticket('new.txt');
    const first=await app.held(url);
    const before=app.blobs();
    assert.equal((await fetch(url,{method:'PUT',body:'parallel'})).status,409);
    assert.deepEqual(app.blobs(),before);assert.throws(()=>app.store.file('a','new.txt'));
    first.req.end('bcdefgh');assert.equal(await first.response,200);
    const saved=app.blobs(), file=app.store.file('a','new.txt');
    for(const body of ['replay one','replay two'])assert.equal((await fetch(url,{method:'PUT',body})).status,409);
    assert.equal((await fetch(await app.ticket('new.txt'),{method:'PUT',body:'conflict'})).status,409);
    assert.deepEqual(app.blobs(),saved);assert.deepEqual(app.store.file('a','new.txt'),file);
    const overwrite=await app.ticket('new.txt',{overwrite:true});
    assert.equal((await fetch(overwrite,{method:'PUT',body:'second version'})).status,200);
    assert.equal(fs.readFileSync(app.store.blobPath(file.blob),'utf8'),'abcdefgh');
    assert.ok(app.store.db.prepare("SELECT detail FROM revisions WHERE action='file-write'").all().some(row=>JSON.parse(row.detail).previous?.blob===file.blob));
    assert.deepEqual(fs.readdirSync(path.join(app.directory,'tmp')),[]);
  }finally{await app.close();}
});

test('abort consumes ticket, frees concurrency, and cannot leave a temporary or immutable blob',async()=>{
  const app=await fixture({principalConcurrent:1});
  try {
    const url=await app.ticket('aborted.txt'), pending=await app.held(url);
    assert.equal((await fetch(await app.ticket('other.txt'),{method:'PUT',body:'other'})).status,429);
    pending.req.destroy();await pending.response;await app.idle();
    assert.deepEqual(app.blobs(),[]);assert.deepEqual(fs.readdirSync(path.join(app.directory,'tmp')),[]);
    assert.equal((await fetch(url,{method:'PUT',body:'retry'})).status,409);
    assert.equal((await fetch(await app.ticket('fresh.txt'),{method:'PUT',body:'fresh'})).status,200);
  }finally{await app.close();}
});

test('revocation during PUT and failed commit leave no new blob or metadata',async()=>{
  const app=await fixture();
  try {
    const pending=await app.held(await app.ticket('revoked.txt'));
    assert.equal((await app.call('archiveStudent',{folder:'a'},'teacher')).status,200);
    pending.req.end('bcdefgh');assert.equal(await pending.response,403);
    assert.deepEqual(app.blobs(),[]);assert.throws(()=>app.store.file('a','revoked.txt'));
    await app.call('restoreStudent',{folder:'a'},'teacher');
    const url=await app.ticket('commit.txt');
    const original=app.store.db.exec.bind(app.store.db);let fail=true;
    app.store.db.exec=sql=>{if(sql==='COMMIT' && fail && app.store.db.prepare('SELECT 1 FROM files WHERE name=?').get('commit.txt')){fail=false;throw new Error('synthetic commit failure');}return original(sql);};
    assert.equal((await fetch(url,{method:'PUT',body:'not committed'})).status,500);
    assert.deepEqual(app.blobs(),[]);assert.throws(()=>app.store.file('a','commit.txt'));
    assert.equal((await fetch(url,{method:'PUT',body:'retry'})).status,409);
  }finally{await app.close();}
});

test('persistent request and byte budgets include failures and reject before creating files',async()=>{
  const app=await fixture({principalBytes:12,principalRequests:3});
  try {
    const invalid=await app.ticket('bad.txt');
    assert.equal((await fetch(invalid,{method:'PUT',body:Buffer.from([255,255,255,255,255,255,255,255])})).status,400);
    const reopened=new Store(app.directory);reopened.close();
    assert.equal((await fetch(await app.ticket('too-much.txt'),{method:'PUT',body:'12345'})).status,429);
    assert.equal((await fetch(await app.ticket('allowed.txt'),{method:'PUT',body:'1234'})).status,200);
    assert.equal((await fetch(await app.ticket('zero.txt'),{method:'PUT',body:''})).status,200);
    assert.equal((await fetch(await app.ticket('fourth.txt'),{method:'PUT',body:''})).status,429);
    assert.equal(app.blobs().length,2);assert.throws(()=>app.store.file('a','too-much.txt'));
  }finally{await app.close();}
});

test('global concurrency and byte limits apply across principals; old windows expire',async()=>{
  const app=await fixture({globalConcurrent:1,globalBytes:10});
  try {
    const pending=await app.held(await app.ticket('held.txt'));
    const other=await app.ticket('teacher.txt',{},'teacher');
    assert.equal((await fetch(other,{method:'PUT',body:'123'})).status,429);
    pending.req.end('bcdefgh');assert.equal(await pending.response,200);
    assert.equal((await fetch(other,{method:'PUT',body:'123'})).status,429);
    app.store.db.prepare('UPDATE used_uploads SET started=?,expires=?').run(Date.now()-3600001,Date.now()-1);
    assert.equal((await fetch(other,{method:'PUT',body:'123'})).status,200);
  }finally{await app.close();}
});

test('rollback and name conflicts never delete preexisting deduplicated revision blobs',async()=>{
  const app=await fixture();
  try {
    const previous=app.store.putBytes(Buffer.from('deduplicated'));
    app.store.saveFile('a','existing.txt',previous);
    app.store.saveFile('a','existing.txt',app.store.putBytes(Buffer.from('current')));
    const before=app.blobs();
    const url=await app.ticket('rollback.txt');
    const original=app.store.db.exec.bind(app.store.db);let fail=true;
    app.store.db.exec=sql=>{if(sql==='COMMIT' && fail && app.store.db.prepare('SELECT 1 FROM files WHERE name=?').get('rollback.txt')){fail=false;throw new Error('synthetic rollback');}return original(sql);};
    assert.equal((await fetch(url,{method:'PUT',body:'deduplicated'})).status,500);
    assert.deepEqual(app.blobs(),before);
    assert.equal(fs.readFileSync(app.store.blobPath(previous.blob),'utf8'),'deduplicated');
    assert.equal((await fetch(await app.ticket('existing.txt'),{method:'PUT',body:'deduplicated'})).status,409);
    assert.deepEqual(app.blobs(),before);
  }finally{await app.close();}
});

test('active upload reservation survives ticket expiry and abandoned leases expire independently',async()=>{
  const app=await fixture({globalConcurrent:1});
  try {
    const pending=await app.held(await app.ticket('held.txt'));
    app.store.db.prepare('UPDATE used_uploads SET expires=? WHERE active=1').run(Date.now()-1);
    const second=await app.ticket('second.txt');
    assert.equal((await fetch(second,{method:'PUT',body:'second'})).status,429);
    pending.req.end('bcdefgh');assert.equal(await pending.response,200);
    app.store.db.prepare('INSERT INTO used_uploads(nonce,expires,principal,started,bytes,active) VALUES(?,?,?,?,?,1)').run('crashed-upload',Date.now()+60000,'synthetic-principal',Date.now()-1830001,128);
    assert.equal((await fetch(second,{method:'PUT',body:'second'})).status,200);
    app.store.db.prepare('UPDATE used_uploads SET active=0 WHERE nonce=?').run('crashed-upload');
  }finally{await app.close();}
});

test('post-commit temporary cleanup failure cannot change successful upload into a 500',async()=>{
  const app=await fixture(),original=fsp.rm;
  try {
    let injected=false;
    fsp.rm=async(location,...args)=>{
      if(!injected && path.dirname(location)===path.join(app.directory,'tmp')){injected=true;const error=new Error('synthetic unlink failure');error.code='EACCES';throw error;}
      return original(location,...args);
    };
    const url=await app.ticket('committed.txt');
    assert.equal((await fetch(url,{method:'PUT',body:'saved'})).status,200);
    assert.equal(injected,true);
    assert.equal(fs.readFileSync(app.store.blobPath(app.store.file('a','committed.txt').blob),'utf8'),'saved');
    assert.equal(app.store.db.prepare('SELECT active FROM used_uploads').get().active,0);
    assert.equal((await fetch(url,{method:'PUT',body:'replay'})).status,409);
  }finally{fsp.rm=original;await app.close();}
});

test('teacher owns audio and PDF mutations; old pupil upload tickets and disguised binaries are rejected',async()=>{
  const app=await fixture();
  try {
    app.store.saveFile('a','source.mp3',app.store.putBytes(Buffer.from('audio')));
    app.store.saveFile('a','sheet.pdf',app.store.putBytes(Buffer.from('%PDF-1.4\n')));
    const before=app.blobs(), key=app.store.folder('a').key;
    for(const name of ['source.mp3','new.wav','sheet.pdf','unsafe.json'])assert.equal((await app.call('uploadUrl',{folder:'a',name,overwrite:true})).status,403);
    for(const name of ['source.mp3','sheet.pdf']) {
      assert.equal((await app.call('rename',{folder:'a',name,newName:'pretend.txt'})).status,403);
      assert.equal((await app.call('delete',{folder:'a',name})).status,403);
    }
    const payload={purpose:'upload',folder:'a',name:'source.mp3',principal:crypto.createHash('sha256').update(key).digest('hex'),accessVersion:0,expires:Date.now()+60000,nonce:'old-nonce',overwrite:true};
    const data=Buffer.from(JSON.stringify(payload)).toString('base64url'),mac=crypto.createHmac('sha256','synthetic-secret').update(data).digest('base64url');
    const allowedUrl=await app.ticket('allowed.txt'), legacyUrl=new URL(allowedUrl);legacyUrl.searchParams.set('token',`${data}.${mac}`);
    assert.equal((await fetch(legacyUrl,{method:'PUT',body:'replacement'})).status,403);
    assert.equal((await fetch(await app.ticket('binary.txt'),{method:'PUT',body:Buffer.from([0,1,2])})).status,400);
    assert.deepEqual(app.blobs(),before);assert.equal(app.store.folder('a').key,key);
    assert.equal((await fetch(allowedUrl,{method:'PUT',body:'Общий текст'})).status,200);
    assert.equal((await app.call('saveMeta',{folder:'a',song:'source',patch:{notes:'Заметки',impulse:'свет'}})).status,200);
    assert.equal((await app.call('rename',{folder:'a',name:'source.mp3',newName:'new.mp3'},'teacher')).status,200);
    assert.equal((await app.call('delete',{folder:'a',name:'sheet.pdf'},'teacher')).status,200);
  }finally{await app.close();}
});

test('upload schema preserves legacy consumed tickets, old keys, and survives reopening',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-upload-migration-'));
  try {
    const db=new DatabaseSync(path.join(directory,'songs.sqlite'));
    db.exec("CREATE TABLE used_uploads(nonce TEXT PRIMARY KEY,expires INTEGER NOT NULL); INSERT INTO used_uploads VALUES('already-used',9999999999999); CREATE TABLE folders(id TEXT PRIMARY KEY,name TEXT NOT NULL,key TEXT NOT NULL UNIQUE,deleted INTEGER NOT NULL DEFAULT 0); INSERT INTO folders VALUES('old','old','old-key',0)");db.close();
    for(let i=0;i<2;i++){
      const store=new Store(directory);
      try{assert.equal(store.folder('old').key,'old-key');assert.equal(store.db.prepare('SELECT nonce FROM used_uploads').get().nonce,'already-used');assert.equal(store.db.prepare('SELECT active FROM used_uploads').get().active,0);}finally{store.close();}
    }
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
