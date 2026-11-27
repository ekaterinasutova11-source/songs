import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../migration/server.mjs';
import { Store } from '../migration/local-store.mjs';
import { AudioProcessor } from '../migration/audio-processing.mjs';

function wave() {
  const rate=8000, count=16000, bytes=Buffer.alloc(44+count*2);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(count*2,40);
  for(let i=0;i<count;i++)bytes.writeInt16LE(Math.round(Math.sin(i/rate*2*Math.PI*440)*(i<rate?8000:24000)),44+i*2);
  return bytes;
}
async function fixture(options={}) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-tools-'));
  const app=createApp({directory,teacherKey:'teacher',signingKey:'test-secret',baseUrl:'http://localhost',readOnly:false,...options});
  for(const [id,name,key]of[['a','Анна','pupil-a'],['b','Борис','pupil-b'],['g','Ансамбль','group']])app.store.db.prepare('INSERT INTO folders(id,name,key) VALUES(?,?,?)').run(id,name,key);
  for(const id of ['a','g'])app.store.saveFile(id,'Песня -.wav',app.store.putBytes(wave()));
  app.store.transaction(()=>app.store.setMembers('g','ensemble',['a']));
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const request=async(action,params={},key='teacher')=>{const res=await fetch(base+'/api',{method:'POST',body:JSON.stringify({action,key,...params})});return {status:res.status,data:await res.json()};};
  const signed=href=>base+new URL(href).pathname+new URL(href).search;
  const close=async()=>{app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));app.store.close();fs.rmSync(directory,{recursive:true,force:true});};
  return {...app,directory,request,signed,close};
}

test('space aliases keep original IDs and previous names, preferences stay personal and survive reopen',async()=>{
  const app=await fixture();let before;
  try{
    const lib=(await app.request('library',{includeSpaces:true},'pupil-a')).data;
    assert.deepEqual(lib.students.map(s=>s.id),['a','g']);assert.equal(lib.preferences.readingFont,'modern');
    before=lib.students.find(s=>s.id==='a').alias;assert.match(before,/^anna-/);assert.equal(before.includes('pupil'),false);
    const bytes=app.store.file('a','Песня -.wav').blob;
    assert.equal((await app.request('renameStudent',{folder:'a',newName:'Анна Иванова'})).status,200);
    const renamed=(await app.request('library',{},'pupil-a')).data.students[0];
    assert.notEqual(renamed.alias,before);assert.ok(renamed.aliases.includes(before));
    assert.equal((await app.request('resolveSpace',{alias:before},'pupil-a')).data.id,'a');
    assert.equal((await app.request('resolveSpace',{alias:before},'pupil-b')).status,403);
    assert.equal(app.store.folder('a').key,'pupil-a');assert.equal(app.store.file('a','Песня -.wav').blob,bytes);
    assert.equal((await app.request('setPreferences',{readingFont:'book',theme:'dark',size:200},'pupil-a')).status,200);
    assert.deepEqual((await app.request('getPreferences',{},'pupil-a')).data.preferences,{readingFont:'book'});
    assert.equal((await app.request('getPreferences',{},'pupil-b')).data.preferences.readingFont,'modern');
    assert.equal((await app.request('getPreferences')).data.preferences.readingFont,'modern');
    assert.equal((await app.request('setPreferences',{readingFont:'unexpected'},'pupil-a')).status,400);
    const other=new Store(app.directory);try{assert.equal(other.folder('a').key,'pupil-a');assert.ok(other.aliases(other.folder('a')).aliases.includes(before));}finally{other.close();}
    await app.request('archiveStudent',{folder:'a'});assert.equal((await app.request('resolveSpace',{alias:before},'pupil-a')).status,403);
    await app.request('restoreStudent',{folder:'a'});assert.equal((await app.request('getPreferences',{},'pupil-a')).data.preferences.readingFont,'book');
  }finally{await app.close();}
});

test('alias and preference schema migration is additive and idempotent on a legacy database',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-alias-migration-'));
  try{
    const db=new DatabaseSync(path.join(directory,'songs.sqlite'));
    db.exec("CREATE TABLE folders(id TEXT PRIMARY KEY,name TEXT NOT NULL,key TEXT NOT NULL UNIQUE,deleted INTEGER NOT NULL DEFAULT 0); INSERT INTO folders VALUES('old','Прежнее имя','unchanged-key',0)");db.close();
    const first=new Store(directory),alias=first.aliases(first.folder('old')).alias;
    first.savePreferences('principal','garden');first.close();
    const second=new Store(directory);try{assert.equal(second.folder('old').key,'unchanged-key');assert.equal(second.aliases(second.folder('old')).alias,alias);assert.equal(second.preferences('principal').readingFont,'garden');assert.equal(second.folder('old').deleted,0);}finally{second.close();}
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('PDF upload is teacher only, validates content, streams Range and revokes shared tickets',async()=>{
  const app=await fixture();
  try{
    assert.equal((await app.request('uploadUrl',{folder:'a',name:'Песня.pdf'},'pupil-a')).status,403);
    assert.equal((await app.request('uploadUrl',{folder:'a',name:'Pretend.mp3'},'pupil-a')).status,403);
    const disguised=(await app.request('uploadUrl',{folder:'a',name:'Pretend.txt'},'pupil-a')).data;
    assert.equal((await fetch(app.signed(disguised.href),{method:'PUT',body:'%PDF-1.4\nsecret document'})).status,403);
    assert.throws(()=>app.store.file('a','Pretend.txt'));
    assert.equal((await app.request('rename',{folder:'a',name:'Песня -.wav',newName:'Bypass.pdf'},'pupil-a')).status,403);
    const bad=(await app.request('uploadUrl',{folder:'g',name:'Песня.pdf'})).data;
    assert.equal((await fetch(app.signed(bad.href),{method:'PUT',body:'Not a PDF'})).status,400);
    assert.throws(()=>app.store.file('g','Песня.pdf'));
    const ticket=(await app.request('uploadUrl',{folder:'g',name:'Песня.pdf'})).data;
    const bytes='%PDF-1.4\nsynthetic test document';
    assert.equal((await fetch(app.signed(ticket.href),{method:'PUT',body:bytes})).status,200);
    assert.equal((await app.request('url',{folder:'g',name:'Песня.pdf'},'pupil-b')).status,403);
    const media=(await app.request('url',{folder:'g',name:'Песня.pdf'},'pupil-a')).data;
    const response=await fetch(app.signed(media.href),{headers:{Range:'bytes=0-4'}});
    assert.equal(response.status,206);assert.equal(response.headers.get('content-type'),'application/pdf');assert.equal(await response.text(),'%PDF-');
    assert.match(media.name,/Ансамбль.*Сад звука\.pdf$/);assert.equal(media.name.endsWith('.pdf.pdf'),false);
    await app.request('setSpaceMembers',{folder:'g',kind:'ensemble',members:[]});
    assert.equal((await fetch(app.signed(media.href))).status,403);
    await app.request('setSpaceMembers',{folder:'g',kind:'ensemble',members:['a']});
    assert.equal((await fetch(app.signed(media.href))).status,403);
    const again=(await app.request('url',{folder:'g',name:'Песня.pdf'},'pupil-a')).data;
    assert.equal((await fetch(app.signed(again.href))).status,200);
  }finally{await app.close();}
});

test('audio processing checks parameters and publication rights before starting any work',async()=>{
  const app=await fixture({audioOptions:{ffmpeg:'intentionally-missing',ffprobe:'intentionally-missing'}});
  try{
    for(const input of [{semitones:13},{semitones:0.3},{speed:0},{speed:'1'},{speed:2}])assert.equal((await app.request('renderAudio',{folder:'a',name:'Песня -.wav',...input},'pupil-a')).status,400);
    assert.equal((await app.request('renderAudio',{folder:'g',name:'Песня -.wav',semitones:2,publish:true},'pupil-a')).status,403);
    assert.equal((await app.request('waveform',{folder:'g',name:'Песня -.wav'},'pupil-b')).status,403);
    const unchanged=await app.request('renderAudio',{folder:'g',name:'Песня -.wav',semitones:0,speed:1},'pupil-a');
    assert.equal(unchanged.status,200);assert.equal(unchanged.data.published,false);assert.equal((await fetch(app.signed(unchanged.data.href))).status,200);
    assert.equal((await app.request('waveform',{folder:'a',name:'Песня -.wav'},'pupil-a')).status,503);
  }finally{await app.close();}
});

test('shared translation edits and own notes are atomic, conflict-safe, and never grant other metadata rights',async()=>{
  const app=await fixture();
  try{
    app.store.saveFile('g','Песня.txt',app.store.putBytes(Buffer.from('Original')));
    const before=app.store.file('g','Песня.txt');
    assert.equal((await app.request('editSong',{folder:'g',song:'песня',patch:{translation:'Общий перевод'},expectedPatch:{translation:''}},'pupil-a')).status,200);
    assert.equal(app.store.folderData('g').meta['песня'].translation,'Общий перевод');
    assert.equal((await app.request('editSong',{folder:'g',song:'песня',lyrics:{name:'Песня.txt',text:'Lost',expectedModified:before.modified},patch:{translation:'Lost'},expectedPatch:{translation:'stale'}},'pupil-a')).status,409);
    assert.equal(app.store.file('g','Песня.txt').blob,before.blob);
    assert.equal((await app.request('editSong',{folder:'g',song:'песня',patch:{notes:'Forbidden'}},'pupil-a')).status,403);
    assert.equal((await app.request('editSong',{folder:'a',song:'песня',patch:{notes:'Общая заметка личного кабинета'}},'pupil-a')).status,200);
    assert.equal(app.store.folderData('a').meta['песня'].notes,'Общая заметка личного кабинета');
    for(const patch of [{impulse:'Запрет'},{tempo:{}},{unknown:'bad'}])assert.equal((await app.request('editSong',{folder:'a',song:'песня',patch},'pupil-a')).status,403);
    assert.equal((await app.request('editSong',{folder:'g',song:'песня',patch:{translation:'Чужой'}},'pupil-b')).status,403);
    await app.request('setSpaceMembers',{folder:'g',kind:'ensemble',members:[]});
    assert.equal((await app.request('editSong',{folder:'g',song:'песня',patch:{translation:'Бывший участник'}},'pupil-a')).status,403);
    assert.equal(app.store.folderData('g').meta['песня'].translation,'Общий перевод');
  }finally{await app.close();}
});

test('concurrent timing drafts reject stale overwrites while legacy clients keep their contract',async()=>{
  const app=await fixture();
  try{
    app.store.saveFile('g','Песня.txt',app.store.putBytes(Buffer.from('Первая\nВторая')));
    const track=app.store.file('g','Песня -.wav'),lyrics=app.store.file('g','Песня.txt');
    const timings={version:1,track:track.name,trackSize:track.size,trackModified:track.modified,lyrics:lyrics.name,lyricsModified:lyrics.modified,lines:[{line:0,text:'Первая',seconds:1.234}]};
    const saved=await app.request('saveTimings',{folder:'g',song:'песня',timings,expectedTimings:null},'pupil-a');assert.equal(saved.status,200);
    assert.equal((await app.request('saveTimings',{folder:'g',song:'песня',timings:{...timings,lines:[]},expectedTimings:null},'pupil-a')).status,409);
    assert.deepEqual(app.store.folderData('g').meta['песня'].timings,timings);
    assert.equal((await app.request('saveTimings',{folder:'g',song:'песня',timings:null,expectedTimings:timings},'pupil-a')).status,200);
    assert.equal((await app.request('saveTimings',{folder:'g',song:'песня',timings},'pupil-a')).status,200,'legacy client omission remains compatible');
  }finally{await app.close();}
});

test('bounded processing queue deduplicates jobs and rejects excess work without losing waiting jobs',async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-queue-')), processor=new AudioProcessor(directory);
  let release;const gate=new Promise(resolve=>release=resolve);let runs=0;
  try{
    const a=processor.enqueue('a',async()=>{runs++;await gate;return 1;});
    assert.equal(processor.enqueue('a',()=>{throw Error('duplicate');}),a);
    const waiting=Array.from({length:4},(_,i)=>processor.enqueue(String(i),async()=>i));
    await assert.rejects(processor.enqueue('excess',async()=>99),error=>error.status===429);
    release();assert.equal(await a,1);assert.deepEqual(await Promise.all(waiting),[0,1,2,3]);assert.equal(runs,1);
  }finally{processor.close();fs.rmSync(directory,{recursive:true,force:true});}
});

test('queue wait expires before processing and derivative cleanup preserves the just-produced result within its bound',async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-cache-')),processor=new AudioProcessor(directory,{maxBytes:100,maxQueueWait:5});
  try{
    let release;const gate=new Promise(resolve=>release=resolve);
    const active=processor.enqueue('active',async()=>{await gate;return 1;});
    let started=false;const stale=processor.enqueue('stale',async()=>{started=true;return 2;});
    const timer=setTimeout(()=>release(),30);
    await assert.rejects(stale,error=>error.status===429);await active;clearTimeout(timer);assert.equal(started,false);
    const oldKey='a'.repeat(64),newKey='b'.repeat(64),old=path.join(processor.directory,oldKey+'.mp3'),fresh=path.join(processor.directory,newKey+'.mp3');
    fs.writeFileSync(old,Buffer.alloc(80));fs.utimesSync(old,new Date(Date.now()-60000),new Date(Date.now()-60000));
    const result=await processor.enqueue('produce',async()=>{fs.writeFileSync(fresh,Buffer.alloc(80));return {key:newKey,path:fresh};});
    assert.equal(result.key,newKey);assert.equal(fs.existsSync(fresh),true);assert.equal(fs.existsSync(old),false);
    assert.ok(fs.readdirSync(processor.directory).reduce((sum,name)=>sum+fs.statSync(path.join(processor.directory,name)).size,0)<=100);
  }finally{processor.close();fs.rmSync(directory,{recursive:true,force:true});}
});

const hasFfmpeg=spawnSync('ffmpeg',['-version'],{windowsHide:true,stdio:'ignore'}).status===0 && spawnSync('ffmpeg',['-hide_banner','-h','filter=rubberband'],{windowsHide:true,encoding:'utf8'}).stdout?.includes('pitchq');
test('real waveform and independent pitch/speed keep the original and protected derivatives', {skip:!hasFfmpeg},async()=>{
  const app=await fixture();
  try{
    const original=app.store.file('g','Песня -.wav');
    app.store.saveFile('a','Playlist -.mp3',app.store.putBytes(Buffer.from(`ffconcat version 1.0\nfile '${app.store.blobPath(original.blob).replaceAll('\\','/')}'\n`)));
    assert.equal((await app.request('waveform',{folder:'a',name:'Playlist -.mp3'},'pupil-a')).status,422,'disguised playlists cannot resolve other server files');
    const waveform=await app.request('waveform',{folder:'g',name:original.name},'pupil-a');
    assert.equal(waveform.status,200);assert.equal(waveform.data.bins,480);assert.equal(waveform.data.peaks.length,480);assert.ok(Math.abs(waveform.data.duration-2)<0.02);assert.ok(waveform.data.peaks[350]>waveform.data.peaks[100]*2);
    const mono=wave(),stereo=Buffer.alloc(44+(mono.length-44)*2);mono.copy(stereo,0,0,44);stereo.writeUInt32LE(stereo.length-8,4);stereo.writeUInt16LE(2,22);stereo.writeUInt32LE(32000,28);stereo.writeUInt16LE(4,32);stereo.writeUInt32LE(stereo.length-44,40);
    for(let i=44;i<mono.length;i+=2){const value=mono.readInt16LE(i),at=44+(i-44)*2;stereo.writeInt16LE(value,at);stereo.writeInt16LE(-value,at+2);}
    app.store.saveFile('g','Stereo -.wav',app.store.putBytes(stereo));
    const antiPhase=(await app.request('waveform',{folder:'g',name:'Stereo -.wav'},'pupil-a')).data;
    assert.ok(Math.max(...antiPhase.peaks)>.5,'opposite stereo phases must remain visible');
    const shifted=await app.request('renderAudio',{folder:'g',name:original.name,semitones:12,speed:0.8},'pupil-a');
    assert.equal(shifted.status,200,JSON.stringify(shifted.data));assert.match(shifted.data.name,/\+12 пт.*0\.8×.*Ансамбль/);assert.equal(shifted.data.published,false);
    const response=await fetch(app.signed(shifted.data.href));assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'audio/mpeg');
    const rendered=path.join(app.directory,'check.mp3');fs.writeFileSync(rendered,Buffer.from(await response.arrayBuffer()));
    const raw=spawnSync('ffmpeg',['-v','error','-i',rendered,'-ac','1','-ar','8000','-f','s16le','pipe:1'],{windowsHide:true,maxBuffer:1048576}).stdout;
    assert.ok(Math.abs(raw.length/2/8000-2.5)<0.15);
    let crossings=0;for(let i=8002;i<16000;i+=2)if(raw.readInt16LE(i-2)<=0 && raw.readInt16LE(i)>0)crossings++;
    assert.ok(crossings*2>820 && crossings*2<940,`measured frequency ${crossings*2}`);
    const published=await app.request('renderAudio',{folder:'g',name:original.name,semitones:12,speed:0.8,publish:true});
    assert.equal(published.status,200);assert.equal(published.data.published,true);assert.ok(app.store.file('g',published.data.fileName).size>0);
    assert.deepEqual(app.store.file('g',original.name),original);
    assert.equal((await app.request('renderAudio',{folder:'g',name:original.name,semitones:12,speed:0.8,publish:true})).status,409);
    await app.request('archiveStudent',{folder:'a'});assert.equal((await fetch(app.signed(shifted.data.href))).status,403);
    await app.request('restoreStudent',{folder:'a'});assert.equal((await fetch(app.signed(shifted.data.href))).status,403);
    assert.equal((await app.request('renderAudio',{folder:'g',name:original.name,semitones:-2},'pupil-b')).status,403);
  }finally{await app.close();}
});
