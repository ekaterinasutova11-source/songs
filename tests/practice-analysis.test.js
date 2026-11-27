import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {analyzeTonality} from '../music-analysis.js';
import {createApp} from '../migration/server.mjs';
import {inheritTrackMetadata} from '../migration/track-metadata.mjs';

function chord(notes,seconds=4){const rate=11025,samples=new Float32Array(rate*seconds);for(let i=0;i<samples.length;i++)for(const midi of notes)samples[i]+=Math.sin(2*Math.PI*440*2**((midi-69)/12)*i/rate)/notes.length;return samples;}
function wav(samples){const bytes=Buffer.alloc(44+samples.length*2);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(11025,24);bytes.writeUInt32LE(22050,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(samples.length*2,40);for(let i=0;i<samples.length;i++)bytes.writeInt16LE(Math.round(samples[i]*28000),44+i*2);return bytes;}
async function fixture(){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-practice-')),app=createApp({directory,teacherKey:'teacher',signingKey:'fixture',baseUrl:'http://localhost',readOnly:false});
 for(const [id,key]of[['a','pupil-a'],['b','pupil-b'],['g','group-key']])app.store.db.prepare('INSERT INTO folders(id,name,key) VALUES(?,?,?)').run(id,id,key);
 app.store.transaction(()=>app.store.setMembers('g','ensemble',['a']));
 app.store.saveFile('g','Song -.wav',app.store.putBytes(wav(chord([48,52,55,60,64,67]))));
 app.store.saveFile('g','Song.txt',app.store.putBytes(Buffer.from('One\nTwo')));
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${app.server.address().port}`;
 const request=async(action,params={},key='teacher')=>{const response=await fetch(base+'/api',{method:'POST',body:JSON.stringify({action,key,...params})});return {status:response.status,data:await response.json()};};
 return {...app,request,close:async()=>{app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));app.store.close();fs.rmSync(directory,{recursive:true,force:true});}};
}
test('bounded tonality estimator distinguishes synthetic major/minor and does not invent a key for silence',async()=>{
 for(const [notes,tonic,mode]of[[[48,52,55,60,64,67],0,'major'],[[45,48,52,57,60,64],9,'minor'],[[50,54,57,62,66,69],2,'major']]){
  const result=await analyzeTonality(chord(notes));assert.equal(result.tonic,tonic);assert.equal(result.mode,mode);assert.ok(result.confidence>=0&&result.confidence<=1);assert.equal(typeof result.uncertain,'boolean');
 }
 assert.equal(await analyzeTonality(new Float32Array(11025*3)),null);
});
test('derived track inheritance keeps original timing, sums transposition/speed and remaps only the derivative seconds',()=>{
 const source={name:'Song -.wav',size:123,modified:'old'},target={name:'Song - (+2).mp3',size:456,modified:'new'};
 const timing={version:1,track:source.name,trackSize:source.size,trackModified:source.modified,lyrics:'Song.txt',lyricsModified:'txt',lines:[{line:0,text:'One',seconds:12}]};
 const entry={timings:structuredClone(timing),tempo:{[source.name]:{bpm:100,offset:.4,beats:'100,200,300'}},tonality:{[source.name]:{tonic:9,mode:'minor',confirmed:true}}};
 const lyrics={name:'Song.txt',modified:'txt'};
 inheritTrackMetadata(entry,source,target,{semitones:2,speed:1.25},lyrics);
 assert.deepEqual(entry.timings,timing);assert.deepEqual(entry.timingsByTrack[source.name],timing);assert.equal(entry.timingsByTrack[target.name].lines[0].seconds,9.6);assert.equal(entry.tempo[target.name].bpm,125);assert.equal(entry.tempo[target.name].beats,'80,160,240');assert.equal(entry.tonality[target.name].tonic,11);
 const next={name:'Song - (+1).mp3',size:789,modified:'newer'};inheritTrackMetadata(entry,target,next,{semitones:-1,speed:.8},lyrics);
 assert.deepEqual(entry.audioVersions[next.name],{sourceTrack:target.name,rootTrack:source.name,semitones:1,speed:1});assert.equal(entry.timingsByTrack[next.name].lines[0].seconds,12);
});
test('stale lyrics binding is retained on the source but never inherited by a new version',()=>{
 const source={name:'Song -.wav',size:123,modified:'old'},target={name:'Song - (+2).mp3',size:456,modified:'new'};
 const timings={version:1,track:source.name,trackSize:source.size,trackModified:source.modified,lyrics:'Song.txt',lyricsModified:'old-txt',lines:[{line:0,text:'Old',seconds:2}]};
 const entry={timings:structuredClone(timings)};
 inheritTrackMetadata(entry,source,target,{semitones:2,speed:1},{name:'Song.txt',modified:'new-txt'});
 assert.deepEqual(entry.timings,timings);assert.equal(entry.timingsByTrack?.[target.name],undefined);assert.equal(entry.audioVersions[target.name].semitones,2);
});
test('per-track drafts, manual tonality and shared links enforce teacher/member/peer roles without losing legacy timings',async()=>{
 const app=await fixture();try{
  const track=app.store.file('g','Song -.wav'),lyrics=app.store.file('g','Song.txt'),timings={version:1,track:track.name,trackSize:track.size,trackModified:track.modified,lyrics:lyrics.name,lyricsModified:lyrics.modified,lines:[{line:0,text:'One',seconds:1.25}]};
  assert.equal((await app.request('saveTimings',{folder:'g',song:'song',track:track.name,timings,expectedTrackTimings:null},'pupil-a')).status,200);
  assert.equal((await app.request('saveTimings',{folder:'g',song:'song',track:track.name,timings,expectedTrackTimings:null},'pupil-a')).status,409);
  assert.equal((await app.request('saveTimings',{folder:'g',song:'song',track:track.name,timings:null},'pupil-b')).status,403);
  app.store.saveFile('g','Song - (other).wav',app.store.file('g',track.name));const other=app.store.file('g','Song - (other).wav');
  const otherTiming={...timings,track:other.name,trackSize:other.size,trackModified:other.modified};
  await app.request('saveTimings',{folder:'g',song:'song',timings:otherTiming});
  await app.request('saveTimings',{folder:'g',song:'song',track:other.name,timings:null},'pupil-a');
  assert.deepEqual(app.store.folderData('g').meta.song.timingsByTrack[track.name],timings);assert.equal(app.store.folderData('g').meta.song.timingsByTrack[other.name],undefined);
  const patch={tonality:{[track.name]:{tonic:9,mode:'minor'}}};
  assert.equal((await app.request('saveMeta',{folder:'g',song:'song',patch},'pupil-a')).status,403);
  assert.equal((await app.request('saveMeta',{folder:'g',song:'song',patch:{tonality:{[track.name]:{tonic:12,mode:'minor'}}}})).status,400);
  assert.equal((await app.request('saveMeta',{folder:'g',song:'song',patch})).status,200);assert.equal(app.store.folderData('g').meta.song.tonality[track.name].confirmed,true);
  const share=await app.request('spaceLink',{folder:'g'},'pupil-a');assert.equal(share.status,200);assert.ok(share.data.href.includes('/#/space/'));assert.ok(!share.data.href.includes('group-key'));assert.ok(!share.data.href.includes('pupil-a'));assert.ok(!share.data.href.includes('teacher'));
  assert.equal((await app.request('spaceLink',{folder:'g'},'pupil-b')).status,403);assert.equal((await app.request('spaceLink',{folder:'b'},'pupil-a')).status,403);
  await app.request('setSpaceMembers',{folder:'g',kind:'ensemble',members:[]});assert.equal((await app.request('spaceLink',{folder:'g'},'pupil-a')).status,403);
 }finally{await app.close();}
});
const hasFfmpeg=spawnSync('ffmpeg',['-hide_banner','-h','filter=rubberband'],{windowsHide:true,encoding:'utf8'}).stdout?.includes('pitchq');
test('actual publication atomically retains source and transfers timing/key; rename/delete maintain derived maps',{skip:!hasFfmpeg},async()=>{
 const app=await fixture();try{
  const track=app.store.file('g','Song -.wav'),lyrics=app.store.file('g','Song.txt'),timings={version:1,track:track.name,trackSize:track.size,trackModified:track.modified,lyrics:lyrics.name,lyricsModified:lyrics.modified,lines:[{line:0,text:'One',seconds:2.5}]};
  await app.request('saveTimings',{folder:'g',song:'song',timings});await app.request('saveMeta',{folder:'g',song:'song',patch:{tonality:{[track.name]:{tonic:0,mode:'major'}}}});
  const before=structuredClone(app.store.folderData('g').meta.song);assert.ok(before.timings,'fixture timings saved');
  assert.equal((await app.request('renderAudio',{folder:'g',name:track.name,semitones:2,speed:1.25,publish:true},'pupil-a')).status,403);
  const published=await app.request('renderAudio',{folder:'g',name:track.name,semitones:2,speed:1.25,publish:true});assert.equal(published.status,200,JSON.stringify(published.data));
  const name=published.data.fileName,entry=app.store.folderData('g').meta.song;assert.deepEqual(entry.timings,before.timings);assert.equal(entry.timingsByTrack[name].lines[0].seconds,2);assert.equal(entry.tonality[name].tonic,2);assert.equal(entry.audioVersions[name].rootTrack,track.name);assert.deepEqual(app.store.file('g',track.name),track);
  const wave=(await app.request('waveform',{folder:'g',name:track.name},'pupil-a')).data;assert.equal(wave.tonality.tonic,0);assert.equal(wave.analysisComplete,true);
  const renamed='Song - (higher).mp3';assert.equal((await app.request('rename',{folder:'g',name,newName:renamed})).status,200);assert.equal(app.store.folderData('g').meta.song.timingsByTrack[renamed].track,renamed);assert.equal(app.store.folderData('g').meta.song.timingsByTrack[name],undefined);
  assert.equal((await app.request('delete',{folder:'g',name:renamed})).status,200);const after=app.store.folderData('g').meta.song;assert.equal(after.audioVersions[renamed],undefined);assert.deepEqual(after.timings,before.timings);assert.equal(after.tonality[track.name].tonic,0);
 }finally{await app.close();}
});


test('pitch-only versions preserve sub-millisecond timing precision and source annotations',()=>{
 const source={name:'Song -.mp3',size:123,modified:'source'},target={name:'Song - higher.mp3',size:234,modified:'target'},lyrics={name:'Song.txt',modified:'text'};
 const timing={version:1,track:source.name,trackSize:source.size,trackModified:source.modified,lyrics:lyrics.name,lyricsModified:lyrics.modified,lines:[{line:0,seconds:1.23456789,text:'[red]**Строка**[/red]'}]};
 const entry={timings:structuredClone(timing)};
 inheritTrackMetadata(entry,source,target,{semitones:3,speed:1},lyrics);
 assert.deepEqual(entry.timings,timing);
 assert.deepEqual(entry.timingsByTrack[target.name].lines,timing.lines);
});
