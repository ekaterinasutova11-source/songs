import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createApp } from '../migration/server.mjs';
import { Store, digest } from '../migration/local-store.mjs';

async function fixture() {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-personal-group-'));
  const signingKey='synthetic-group-signing';
  const app=createApp({directory,teacherKey:'teacher',signingKey,baseUrl:'http://localhost',readOnly:false,rateLimits:false});
  for(const id of ['a','b','other-account','g','h'])app.store.db.prepare('INSERT INTO folders(id,name,key) VALUES(?,?,?)').run(id,id,'key-'+id);
  app.store.transaction(()=>{
    for(const group of ['g','h']){
      app.store.saveFile(group,'Shared -.mp3',app.store.putBytes(Buffer.from('synthetic audio')));
      app.store.saveFile(group,'Shared.txt',app.store.putBytes(Buffer.from('Original lyrics')));
    }
    app.store.setMembers('g','duet',['a','b']);
    app.store.setMembers('h','ensemble',['a','other-account']);
  });
  const originalKeys=()=>app.store.db.prepare('SELECT id,key FROM folders ORDER BY id').all();
  const beforeKeys=originalKeys();
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const call=async(action,params={},key='teacher')=>{const response=await fetch(base+'/api',{method:'POST',body:JSON.stringify({action,key,...params})});return {status:response.status,data:await response.json()};};
  const signed=href=>base+new URL(href).pathname+new URL(href).search;
  const legacy=(purpose,changes={})=>{
    const group=app.store.folder('g');
    const payload={purpose,folder:'g',name:purpose==='upload'?'Legacy.txt':'Shared -.mp3',principal:digest('key-g'),memberId:'g',accessVersion:group.access_version,memberVersion:group.access_version,nonce:crypto.randomUUID(),expires:Date.now()+60000,...changes};
    const data=Buffer.from(JSON.stringify(payload)).toString('base64url'),mac=crypto.createHmac('sha256',signingKey).update(data).digest('base64url');
    return `${base}/${purpose}?token=${data}.${mac}`;
  };
  const close=async()=>{app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));app.store.close();fs.rmSync(directory,{recursive:true,force:true});};
  return {...app,directory,call,signed,legacy,originalKeys,beforeKeys,close};
}

test('a confirmed group key yields only a personal-access transition for every API action',async()=>{
  const app=await fixture();
  try {
    const before=app.store.folderData('g');
    const params={folder:'g',song:'shared',name:'Shared.txt',text:'Forbidden edit',newName:'Other.txt',patch:{translation:'Forbidden'},semitones:2};
    for(const action of ['library','url','uploadUrl','saveLyrics','saveTimings','saveMeta','editSong','renameSong','rename','delete','waveform','renderAudio','resolveSpace','getPreferences','setPreferences']) {
      const result=await app.call(action,params,'key-g');
      assert.equal(result.status,403,action);assert.equal(result.data.code,'PERSONAL_ACCESS_REQUIRED',action);assert.equal(result.data.spaceId,'g',action);
      assert.deepEqual(Object.keys(result.data).sort(),['code','error','spaceId']);
    }
    assert.deepEqual(app.store.folderData('g'),before);
    assert.deepEqual(app.originalKeys(),app.beforeKeys);
    assert.equal(app.store.canReadSpace('g','g'),false);
    for(const key of ['missing-key','key-g-invalid']) {
      const denied=await app.call('library',{},key);assert.equal(denied.status,403);assert.equal(denied.data.spaceId,undefined);assert.equal(denied.data.code,undefined);
    }
    assert.equal((await app.call('library')).status,200);
  }finally{await app.close();}
});

test('previous group-issued media/rendered/upload tickets stay revoked across member changes and archive restore',async()=>{
  const app=await fixture();
  try {
    const urls=['media','rendered','upload'].map(purpose=>[purpose,app.legacy(purpose)]);
    // Pre-membership tickets may omit memberId; this must not restore group identity.
    urls.push(['media',app.legacy('media',{memberId:undefined,memberVersion:undefined})]);
    const assertDenied=async()=>{
      for(const [purpose,url] of urls){
        const response=await fetch(url,purpose==='upload'?{method:'PUT',body:'Must not persist'}:{});
        assert.equal(response.status,403);const body=await response.json();assert.equal(body.code,'PERSONAL_ACCESS_REQUIRED');assert.equal(body.spaceId,undefined);
      }
    };
    await assertDenied();
    await app.call('setSpaceMembers',{folder:'g',kind:'duet',members:['b']});await assertDenied();
    await app.call('archiveStudent',{folder:'g'});await assertDenied();
    await app.call('restoreStudent',{folder:'g'});await app.call('setSpaceMembers',{folder:'g',kind:'duet',members:['a','b']});await assertDenied();
    const reopened=new Store(app.directory);try{assert.deepEqual(reopened.db.prepare('SELECT id,key FROM folders ORDER BY id').all(),app.beforeKeys);assert.equal(reopened.canReadSpace('g','g'),false);}finally{reopened.close();}
    assert.throws(()=>app.store.file('g','Legacy.txt'));
    assert.equal(app.store.db.prepare('SELECT COUNT(*) n FROM used_uploads').get().n,0);
    assert.deepEqual(app.originalKeys(),app.beforeKeys);
  }finally{await app.close();}
});

test('one personal key accesses multiple direct memberships and edits shared text/timings without merging other keys',async()=>{
  const app=await fixture();
  try {
    const library=(await app.call('library',{includeSpaces:true},'key-a')).data;
    assert.equal(library.ownId,'a');assert.deepEqual(library.students.map(row=>row.id),['a','g','h']);
    assert.ok(library.students.every(row=>!('key' in row)&&!('members' in row)));
    assert.deepEqual((await app.call('library',{},'key-a')).data.students.map(row=>row.id),['a']);
    assert.deepEqual((await app.call('library',{includeSpaces:true},'key-other-account')).data.students.map(row=>row.id),['other-account','h']);
    for(const group of ['g','h']) {
      const folder=library.students.find(row=>row.id===group);
      const resolved=await app.call('resolveSpace',{alias:folder.alias},'key-a');assert.equal(resolved.status,200);assert.equal(resolved.data.id,group);
      const ticket=await app.call('url',{folder:group,name:'Shared -.mp3'},'key-a');assert.equal(ticket.status,200);assert.equal(await(await fetch(app.signed(ticket.data.href))).text(),'synthetic audio');
      const lyrics=app.store.file(group,'Shared.txt');
      assert.equal((await app.call('saveLyrics',{folder:group,name:lyrics.name,text:'Personal member edit',expectedModified:lyrics.modified},'key-a')).status,200);
      const next=app.store.file(group,'Shared.txt'),track=app.store.file(group,'Shared -.mp3');
      const timings={version:1,track:track.name,trackSize:track.size,trackModified:track.modified,lyrics:next.name,lyricsModified:next.modified,lines:[{line:0,seconds:0.5,text:'Personal member edit'}]};
      assert.equal((await app.call('saveTimings',{folder:group,song:'shared',timings},'key-a')).status,200);
    }
    assert.equal((await app.call('url',{folder:'g',name:'Shared -.mp3'},'key-other-account')).status,403);
    assert.deepEqual(app.originalKeys(),app.beforeKeys);
  }finally{await app.close();}
});

test('personal removal and archive revoke group tickets; teacher access and all old keys remain intact',async()=>{
  const app=await fixture();
  try {
    const media=async(key='key-a')=>app.signed((await app.call('url',{folder:'g',name:'Shared -.mp3'},key)).data.href);
    const removed=await media(),teacher=await media('teacher');
    await app.call('setSpaceMembers',{folder:'g',kind:'duet',members:['b']});assert.equal((await fetch(removed)).status,403);
    await app.call('setSpaceMembers',{folder:'g',kind:'duet',members:['a','b']});assert.equal((await fetch(removed)).status,403);
    const archived=await media();await app.call('archiveStudent',{folder:'a'});assert.equal((await fetch(archived)).status,403);
    await app.call('restoreStudent',{folder:'a'});assert.equal((await fetch(archived)).status,403);assert.equal((await fetch(await media())).status,200);
    await app.call('archiveStudent',{folder:'g'});assert.equal((await fetch(teacher)).status,200);
    const teacherLibrary=await app.call('library');assert.equal(teacherLibrary.status,200);assert.ok(teacherLibrary.data.students.find(row=>row.id==='g').archivedAt);
    assert.deepEqual(app.originalKeys(),app.beforeKeys);
  }finally{await app.close();}
});
