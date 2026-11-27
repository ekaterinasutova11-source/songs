import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createApp} from '../migration/server.mjs';
import {cleanPatch} from '../migration/local-store.mjs';

test('author is a bounded plain string, can be cleared and never changes other metadata',()=>{
  assert.deepEqual(cleanPatch({author:'  Имя\n Автора  '}),{author:'Имя Автора'});
  assert.deepEqual(cleanPatch({author:''}),{author:''});
  for(const author of ['x'.repeat(201),{},'name\0'])assert.throws(()=>cleanPatch({author}),e=>e.status===400);
});
test('teacher and group member edit author with conflict checks while peers cannot access the song',async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-author-'));
  const app=createApp({directory,teacherKey:'teacher',signingKey:'fixture',baseUrl:'http://localhost',readOnly:false});
  for(const [id,key]of [['a','pupil-a'],['b','pupil-b'],['g','group-key']])app.store.db.prepare('INSERT INTO folders(id,name,key) VALUES(?,?,?)').run(id,id,key);
  app.store.setMembers('g','ensemble',['a']);
  app.store.saveFile('g','Song.txt',app.store.putBytes(Buffer.from('Unchanged text')));
  app.store.saveMeta('g',{songs:{song:{notes:'Keep notes',translation:'Keep translation',timings:{legacy:true}}}});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${app.server.address().port}`;
  const call=async(key,patch,expectedPatch)=>{const r=await fetch(base+'/api',{method:'POST',body:JSON.stringify({key,action:'editSong',folder:'g',song:'song',patch,expectedPatch})});return r.status;};
  try{
    assert.equal(await call('teacher',{author:'First'},{author:''}),200);
    assert.equal(await call('pupil-a',{author:'Second'},{author:'First'}),200);
    assert.equal(await call('pupil-a',{author:'Stale'},{author:'First'}),409);
    assert.equal(await call('pupil-b',{author:'Intruder'}),403);
    assert.equal(await call('pupil-a',{notes:'Forbidden group note'}),403);
    assert.deepEqual(app.store.folderData('g').meta.song,{notes:'Keep notes',translation:'Keep translation',timings:{legacy:true},author:'Second'});
    assert.equal(await call('teacher',{author:''},{author:'Second'}),200);
    assert.equal(app.store.folderData('g').meta.song.author,'');
  }finally{app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));app.store.close();fs.rmSync(directory,{recursive:true,force:true});}
});
