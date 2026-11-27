import test from 'node:test';
import assert from 'node:assert/strict';
import {timingsForTrack,activeTimedLine,validateTimings} from '../lyrics.js';
import {trackDescription} from '../track-analysis.js';

test('per-track bindings preserve the original and never seek an unrelated recording',()=>{
  const legacy={version:1,track:'Song -.mp3',trackSize:10,trackModified:'old',lyrics:'Song.txt',lyricsModified:'txt',lines:[{line:0,text:'Line',seconds:4}]};
  const changed={...legacy,track:'Song - (+2).mp3',trackSize:12,trackModified:'new',lines:[{line:0,text:'Line',seconds:2}]};
  const song={lyrics:{name:'Song.txt',modified:'txt'},variants:[{kind:'minus',file:{name:legacy.track,size:10,modified:'old'}},{kind:'minus',file:{name:changed.track,size:12,modified:'new'}}],meta:{timings:legacy,timingsByTrack:{[changed.track]:changed}}};
  assert.equal(timingsForTrack(song,legacy.track),legacy);
  assert.equal(timingsForTrack(song,changed.track),changed);
  assert.equal(timingsForTrack(song,'Unrelated.mp3'),null);
  assert.equal(validateTimings(timingsForTrack(song,changed.track),song,'Line').lines[0].seconds,2);
  assert.equal(legacy.lines[0].seconds,4);
});
test('following uses source seconds, handles seeking backwards and unsorted bindings',()=>{
  const lines=[{line:3,seconds:8},{line:0,seconds:1},{line:2,seconds:4}];
  assert.equal(activeTimedLine(lines,.5),null);assert.equal(activeTimedLine(lines,6),2);
  assert.equal(activeTimedLine(lines,9),3);assert.equal(activeTimedLine(lines,1.5),0);
  assert.equal(activeTimedLine(lines,NaN),null);
});
test('track labels transpose confirmed root key and retain cumulative version identity',()=>{
  const song={meta:{tonality:{root:{tonic:9,mode:'minor'}},audioVersions:{shift:{rootTrack:'root',semitones:2,speed:1.25}}}};
  assert.match(trackDescription(song,'shift',{tempo:{bpm:115}}),/Си минор.*\+2 пт.*1.25×/);
  assert.doesNotMatch(trackDescription(song,'shift',{tempo:{bpm:115}}),/BPM/);
  assert.doesNotMatch(trackDescription(song,'shift'),/авто/);
  assert.match(trackDescription({meta:{}},'root',{tonality:{tonic:0,mode:'major',uncertain:true}}),/До мажор.*авто, проверьте.*оригинал/);
});

test('a read-only plus timing view must be explicitly allowed and cannot mutate saved minus bindings',()=>{
  const original={version:1,track:'Example -.wav',trackSize:10,trackModified:'a',lyrics:'Example.txt',lyricsModified:'t',lines:[{line:0,text:'Line',seconds:1.234}]};
  const song={lyrics:{name:'Example.txt',modified:'t'},variants:[{kind:'minus',file:{name:original.track,size:10,modified:'a'}},{kind:'plus',file:{name:'Example +.wav',size:20,modified:'b'}}],meta:{timings:original}};
  const before=JSON.stringify(song.meta);
  const view={...original,track:'Example +.wav',trackSize:20,trackModified:'b'};
  assert.equal(validateTimings(view,song,'Line').valid,false);
  assert.equal(validateTimings(view,song,'Line',{allowAnyTrack:true}).valid,true);
  assert.equal(validateTimings({...view,trackModified:'stale'},song,'Line',{allowAnyTrack:true}).valid,false);
  assert.equal(JSON.stringify(song.meta),before);assert.equal(original.lines[0].seconds,1.234);
});
