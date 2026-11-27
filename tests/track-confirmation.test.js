import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmedTonality,trackDescription} from '../track-analysis.js';
test('only confirmed or legacy manual tonality reaches track cards; explicit automatic flags win',()=>{
 const base={tonic:7,mode:'major'};
 for(const flags of [{},{confirmed:true},{manual:true}])assert.equal(confirmedTonality({meta:{tonality:{a:{...base,...flags}}}},'a').tonic,7);
 for(const flags of [{confirmed:false},{manual:false},{auto:true},{source:'auto'},{uncertain:true},{confirmed:true,source:'auto'}])assert.equal(confirmedTonality({meta:{tonality:{a:{...base,...flags}}}},'a'),null);
 assert.equal(confirmedTonality({meta:{}},'a'),null);
 assert.match(trackDescription({meta:{}},'a',{musicalKey:base}),/авто/);
});
test('confirmed root key follows pitch versions without mutating source metadata',()=>{
 const song={meta:{tonality:{root:{tonic:0,mode:'minor',confirmed:true}},audioVersions:{shift:{rootTrack:'root',semitones:-2,speed:1}}}};
 const original=JSON.stringify(song);assert.equal(confirmedTonality(song,'shift').tonic,10);assert.equal(JSON.stringify(song),original);
 song.meta.tonality.shift={tonic:3,mode:'major',confirmed:false};assert.equal(confirmedTonality(song,'shift'),null);
});
