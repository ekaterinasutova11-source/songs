import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AudioProcessor, audioEnvironment, sandboxCommand } from '../migration/audio-processing.mjs';

test('audio subprocess receives only an explicit environment and no API credentials',async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-audio-env-'));
  const processor=new AudioProcessor(directory);
  const names=['TEACHER_KEY','SIGNING_KEY','CLOUD_PASSWORD','NODE_OPTIONS','LD_PRELOAD'];
  const previous=Object.fromEntries(names.map(name=>[name,process.env[name]]));
  try {
    for(const name of names)process.env[name]='synthetic-nonsecret-marker';
    const actual=JSON.parse(await processor.run(process.execPath,['-e','process.stdout.write(JSON.stringify({keys:Object.keys(process.env),cwd:process.cwd()}))']));
    for(const name of names)assert.ok(!actual.keys.includes(name));
    assert.ok(actual.cwd.startsWith(path.join(directory,'audio-cache','job-')));
    assert.deepEqual(fs.readdirSync(path.join(directory,'audio-cache')),[]);
    assert.deepEqual(Object.keys(audioEnvironment(directory)).sort(),(process.platform==='win32'?['HOME','LANG','PATH','SystemRoot','TMPDIR']:['HOME','LANG','PATH','TMPDIR']).sort());
  } finally {
    for(const name of names)if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];
    processor.close();fs.rmSync(directory,{recursive:true,force:true});
  }
});

test('sandbox maps one input and one isolated output directory, denies network and clears inherited env',()=>{
  const source=path.resolve('/synthetic/private/blobs/abc'),work=path.resolve('/synthetic/private/audio-cache/job-abc'),output=path.resolve('/synthetic/private/audio-cache/output.part'),binary=path.resolve('/opt/songs-tools/ffmpeg-8.1.3/bin/ffmpeg');
  const command=sandboxCommand(binary,['-i',source,'-f','mp3',output],{source,work,output});
  assert.equal(command.binary,'/usr/bin/bwrap');
  for(const flag of ['--unshare-all','--die-with-parent','--new-session','--clearenv'])assert.ok(command.args.includes(flag));
  assert.ok(!command.args.includes('--share-net'));assert.ok(!command.args.includes(path.dirname(source)));
  assert.ok(!command.args.includes('--proc'));assert.ok(!command.args.includes('/proc'));
  assert.ok(!command.args.includes('--disable-userns'));assert.ok(command.args.includes('--seccomp'));
  assert.equal(command.args[command.args.indexOf(source)+1],'/input');
  assert.equal(command.args[command.args.indexOf(work)+1],'/work');
  assert.deepEqual(command.args.slice(-6),[binary,'-i','/input','-f','mp3','/work/output.part']);
  assert.throws(()=>sandboxCommand('ffmpeg',[],{source,work}),/absolute/);
});

test('sandbox setup failure fails closed and removes its temporary job directory',async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-audio-closed-'));
  const processor=new AudioProcessor(directory,{sandbox:true,sandboxOptions:{bwrap:path.join(directory,'missing-bwrap')}});
  try {
    await assert.rejects(processor.run(path.resolve('/fake/ffmpeg'),[],undefined,{source:path.resolve('/fake/source')}),error=>error.status===503);
    assert.deepEqual(fs.readdirSync(path.join(directory,'audio-cache')),[]);
  }finally{processor.close();fs.rmSync(directory,{recursive:true,force:true});}
});
