import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createApp} from '../migration/server.mjs';
import {Store} from '../migration/local-store.mjs';
import {orderedSongKeys} from '../song-order-model.js';
import {DatabaseSync} from 'node:sqlite';

test('additive personal-order migration preserves a pre-existing folder, key and preference',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-order-migration-'));
 const db=new DatabaseSync(path.join(directory,'songs.sqlite'));
 db.exec("CREATE TABLE folders(id TEXT PRIMARY KEY,name TEXT NOT NULL,key TEXT NOT NULL UNIQUE,deleted INTEGER NOT NULL DEFAULT 0); INSERT INTO folders VALUES('old','Прежний ученик','synthetic-old-key',0);CREATE TABLE user_preferences(principal TEXT PRIMARY KEY,reading_font TEXT NOT NULL);INSERT INTO user_preferences VALUES('synthetic-principal','book');");db.close();
 const store=new Store(directory);try{assert.equal(store.folder('old').key,'synthetic-old-key');assert.deepEqual(store.preferences('synthetic-principal'),{readingFont:'book'});assert.deepEqual(store.songOrder('synthetic-principal','old'),[]);}finally{store.close();fs.rmSync(directory,{recursive:true,force:true});}
});

test('personal order ignores removed keys and appends new songs without duplicates',()=>{
 assert.deepEqual(orderedSongKeys(['a','b','c'],['b','gone','b','a']),['b','a','c']);
});

test('order sync is isolated by account, rejects foreign/archived spaces and preserves materials',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-order-')),mail=[];
 const app=createApp({directory,teacherKey:'teacher',signingKey:'synthetic-order',baseUrl:'http://localhost',readOnly:false,rateLimits:false,authOptions:{sendEmail:async m=>mail.push(m)}});
 for(const id of ['a','b','g'])app.store.db.prepare('INSERT INTO folders(id,name,key) VALUES(?,?,?)').run(id,id,'key-'+id);
 app.store.transaction(()=>{app.store.setMembers('g','ensemble',['a','b']);for(const id of ['a','b','g'])for(const title of ['First','Second'])app.store.saveFile(id,title+'.txt',app.store.putBytes(Buffer.from(title)));});
 const before=JSON.stringify(app.store.folderData('g'));
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${app.server.address().port}`;
 const post=async(route,body,token)=>{const r=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
 const api=(action,body={},token)=>post('/api',{action,...body},token);
 const login=async(email,folder)=>{const start=await post('/auth/email/start',{email,client:'native'});const verify=await post('/auth/email/verify',{challengeId:start.data.challengeId,code:mail.at(-1).code,client:'native'});assert.equal(verify.status,200);assert.equal((await api('bindAccountSpaces',{key:'teacher',accountId:verify.data.user.id,folderIds:[folder]})).status,200);return verify.data.sessionToken;};
 try{
  const a=await login('a@example.test','a'),b=await login('b@example.test','b');
  assert.equal((await api('setSongOrder',{folder:'g',order:['second','first']},a)).status,200);
  const libraryA=await api('library',{},a),libraryB=await api('library',{},b);
  assert.deepEqual(libraryA.data.students.find(s=>s.id==='g').songOrder,['second','first']);assert.deepEqual(libraryB.data.students.find(s=>s.id==='g').songOrder,[]);
  assert.equal((await api('setSongOrder',{folder:'b',order:['first']},a)).status,403);
  assert.equal((await api('setSongOrder',{folder:'g',order:['first','first']},a)).status,400);
  assert.equal((await api('setSongOrder',{folder:'g',order:['missing']},a)).status,409);
  assert.equal((await api('setSongOrder',{key:'key-g',folder:'g',order:['first']})).status,403);
  assert.equal(JSON.stringify(app.store.folderData('g')),before);
  await api('archiveStudent',{key:'teacher',folder:'a'});
  assert.equal((await api('setSongOrder',{folder:'g',order:['first']},a)).status,403);
  await api('restoreStudent',{key:'teacher',folder:'a'});
 }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));app.store.close();}
 const reopened=new Store(directory);try{const rows=reopened.db.prepare('SELECT song_order FROM user_song_order').all();assert(rows.some(r=>r.song_order==='["second","first"]'));assert.equal(JSON.stringify(reopened.folderData('g')),before);}finally{reopened.close();fs.rmSync(directory,{recursive:true,force:true});}
});
