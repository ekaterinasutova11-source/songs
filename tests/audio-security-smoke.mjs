// Linux-only synthetic proof. Never opens the working library or requires its keys.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { AudioProcessor, audioEnvironment, sandboxCommand } from '../migration/audio-processing.mjs';

const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-audio-isolation-'));
const ffmpeg='/opt/songs-tools/ffmpeg-8.1.3/bin/ffmpeg',ffprobe='/opt/songs-tools/ffmpeg-8.1.3/bin/ffprobe';
const processor=new AudioProcessor(directory,{ffmpeg,ffprobe,sandbox:true});
const spawnSandbox=(command,work)=>{
  const filter=fs.openSync('/opt/songs-tools/ffmpeg-8.1.3/share/songs-audio.seccomp','r');
  try {return spawnSync(command.binary,command.args,{env:audioEnvironment(work),encoding:'utf8',maxBuffer:2097152,stdio:['ignore','pipe','pipe',filter]});}
  finally {fs.closeSync(filter);}
};
const originalRun=processor.run.bind(processor);
processor.run=async(binary,args,onData,files)=>{
  try{return await originalRun(binary,args,onData,files);}catch(error){
    if(error.message==='Некорректный результат обработки')throw error;
    const work=fs.mkdtempSync(path.join(directory,'diagnostic-'));
    const command=sandboxCommand(binary,args,{...files,work});
    const detail=spawnSandbox(command,work);
    console.error('Synthetic diagnostic:',detail.stderr);throw error;
  }
};
try {
  const rate=8000,count=16000,bytes=Buffer.alloc(44+count*2),source=path.join(directory,'synthetic.wav');
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(count*2,40);
  for(let i=0;i<count;i++)bytes.writeInt16LE(Math.round(Math.sin(i/rate*2*Math.PI*440)*12000),44+i*2);
  fs.writeFileSync(source,bytes,{mode:0o600});
  const work=fs.mkdtempSync(path.join(directory,'proof-'));
  const python="import os,socket,json,ctypes; c=ctypes.CDLL(None,use_errno=True); c.syscall(272,0x10000000); unshare=ctypes.get_errno(); c.syscall(308,-1,0); setns=ctypes.get_errno(); c.syscall(435,0,0); clone3=ctypes.get_errno(); c.syscall(56,0x10010000,0,0,0,0); cloneuser=ctypes.get_errno(); s=socket.socket(); s.settimeout(0.1); print(json.dumps({'db':os.path.exists('/var/lib/songs/songs.sqlite'),'keys':os.path.exists('/etc/songs/app.env'),'proc':os.path.exists('/proc'),'connect':s.connect_ex(('1.1.1.1',443)),'input':os.path.getsize('/input'),'marker':'SYNTHETIC_SECRET_MARKER' in os.environ,'unshareErrno':unshare,'setnsErrno':setns,'clone3Errno':clone3,'cloneUserErrno':cloneuser})); open('/work/ok','w').write('ok')";
  const command=sandboxCommand('/usr/bin/python3',['-c',python],{source,work});
  const proof=spawnSandbox(command,work);
  assert.equal(proof.status,0,proof.stderr);
  const isolated=JSON.parse(proof.stdout);assert.equal(isolated.db,false);assert.equal(isolated.keys,false);assert.equal(isolated.proc,false);assert.equal(isolated.marker,false);assert.equal(isolated.input,bytes.length);assert.notEqual(isolated.connect,0);assert.equal(fs.readFileSync(path.join(work,'ok'),'utf8'),'ok');
  assert.equal(isolated.unshareErrno,1);assert.equal(isolated.setnsErrno,1);assert.equal(isolated.clone3Errno,38);assert.equal(isolated.cloneUserErrno,1);
  const probeCommand=sandboxCommand(ffprobe,['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',source],{source,work});
  const probe=spawnSandbox(probeCommand,work);assert.equal(probe.status,0,probe.stderr);
  const untrustedOutput=path.join(directory,'forbidden.mp3');
  await assert.rejects(processor.run('/usr/bin/python3',['-c',"import os; os.symlink('/var/lib/songs/songs.sqlite','/work/output.part')"],undefined,{source,output:untrustedOutput}),error=>error.status===422);
  assert.equal(fs.existsSync(untrustedOutput),false);
  const waveform=await processor.waveform(source,'synthetic-source');assert.equal(waveform.bins,480);assert.ok(Math.max(...waveform.peaks)>0.2);
  const rendered=await processor.render(source,'synthetic-source',{semitones:12,speed:0.8});assert.ok(rendered.size>0);
  const duration=await processor.duration(rendered.path);assert.ok(Math.abs(duration-2.5)<0.15);
  // Read binary output through the callback, keeping run's text mode out of DSP checks.
  let chunks=[];await processor.run(ffmpeg,['-v','error','-i',rendered.path,'-ac','1','-ar','8000','-f','s16le','pipe:1'],chunk=>chunks.push(chunk),{source:rendered.path});
  const samples=Buffer.concat(chunks);let crossings=0;
  for(let i=8002;i<16000;i+=2)if(samples.readInt16LE(i-2)<=0&&samples.readInt16LE(i)>0)crossings++;
  assert.ok(crossings*2>820&&crossings*2<940);
  assert.deepEqual(fs.readFileSync(source),bytes);
  console.log(JSON.stringify({ok:true,isolation:{noDatabase:!isolated.db,noKeys:!isolated.keys,noProc:!isolated.proc,noNetwork:isolated.connect!==0,noFurtherNamespaces:true},waveformBins:waveform.bins,renderedBytes:rendered.size,duration,pitchHz:crossings*2,originalPreserved:true}));
} finally {processor.close();fs.rmSync(directory,{recursive:true,force:true});}
