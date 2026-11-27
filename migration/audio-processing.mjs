// One bounded queue for private waveform/pitch work. Cache contains derivatives only;
// originals, revisions and backups are never removed here.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HttpError, digest } from './local-store.mjs';
import { analyzeTonality } from '../music-analysis.js';

// Refuse playlists/concat demuxers hidden behind an audio filename: they could
// otherwise reference a different pupil's blob or an arbitrary server file.
const inputSafety=['-protocol_whitelist','file,pipe','-format_whitelist','mp3,wav,mov,aac,ogg,flac,matroska,webm'];

export function audioEnvironment(directory) {
  return {PATH:process.platform==='win32' ? (process.env.PATH || process.env.Path || '') : '/usr/local/bin:/usr/bin:/bin',LANG:'C.UTF-8',HOME:directory,TMPDIR:directory,
    ...(process.platform==='win32' && process.env.SystemRoot ? {SystemRoot:process.env.SystemRoot} : {})};
}

export function sandboxCommand(binary,args,{source,work,output,tools='/opt/songs-tools',bwrap='/usr/bin/bwrap'}) {
  if(!path.isAbsolute(binary)||!path.isAbsolute(source)||!path.isAbsolute(work))throw new Error('Sandbox requires absolute paths');
  const mounts=['--unshare-all','--unshare-user','--seccomp','3','--die-with-parent','--new-session','--cap-drop','ALL','--clearenv','--ro-bind','/usr','/usr'];
  for(const dir of ['/lib','/lib64'])if(fs.existsSync(dir))mounts.push('--ro-bind',dir,dir);
  mounts.push('--ro-bind',tools,tools,'--dir','/etc');
  if(fs.existsSync('/etc/ld.so.cache'))mounts.push('--ro-bind','/etc/ld.so.cache','/etc/ld.so.cache');
  // Do not mount proc: the parent systemd unit masks kernel proc paths, and
  // Linux forbids an unprivileged namespace from mounting a less-masked proc.
  // FFmpeg needs no proc filesystem; hiding it also hides other processes.
  mounts.push('--dev','/dev','--tmpfs','/tmp','--ro-bind',source,'/input','--bind',work,'/work','--chdir','/work',
    '--setenv','PATH','/usr/bin:/bin','--setenv','LANG','C.UTF-8','--setenv','HOME','/work','--setenv','TMPDIR','/tmp');
  return {binary:bwrap,args:[...mounts,'--',binary,...args.map(arg=>arg===source?'/input':arg===output?'/work/output.part':arg)]};
}

export class AudioProcessor {
  constructor(directory, {ffmpeg=process.env.FFMPEG_PATH || 'ffmpeg', ffprobe=process.env.FFPROBE_PATH || 'ffprobe', maxBytes=536870912, ttl=86400000, timeout=140000, maxQueueWait=20000,sandbox=process.env.AUDIO_SANDBOX==='bubblewrap',sandboxOptions={}} = {}) {
    this.directory=path.join(directory,'audio-cache'); this.ffmpeg=ffmpeg; this.ffprobe=ffprobe;
    this.maxBytes=maxBytes; this.ttl=ttl; this.timeout=timeout; this.maxQueueWait=maxQueueWait;this.tasks=new Map(); this.queue=[]; this.running=false;
    this.protected=new Set(); this.children=new Set(); this.closed=false;
    this.sandbox=sandbox;this.sandboxOptions=sandboxOptions;
    fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
  }
  async run(binary,args,onData,files={}) {
    if(this.closed)throw new HttpError(503,'Обработка остановлена');
    const work=await fsp.mkdtemp(path.join(this.directory,'job-'));
    try {
      if(this.sandbox) {
        const command=sandboxCommand(binary,args,{...this.sandboxOptions,...files,work});binary=command.binary;args=command.args;
      }
      const result=await new Promise((resolve,reject)=>{
      let filter;
      if(this.sandbox) {
        try { filter=fs.openSync(this.sandboxOptions.seccompPath || '/opt/songs-tools/ffmpeg-8.1.3/share/songs-audio.seccomp','r'); }
        catch { reject(new HttpError(503,'Обработка аудио временно недоступна'));return; }
      }
      let child;
      try { child=spawn(binary,args,{windowsHide:true,env:audioEnvironment(work),cwd:work,stdio:['ignore','pipe','pipe',...(this.sandbox?[filter]:[])]}); }
      finally { if(filter!==undefined)fs.closeSync(filter); }
      this.children.add(child);
      let output='',errorText='',timedOut=false;
      const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},Math.max(1,Math.min(this.timeout,(this.deadline??Infinity)-Date.now())));
      child.stdout.on('data',chunk=>{if(onData)onData(chunk);else if(output.length<1048576)output+=chunk.toString();});
      child.stderr.on('data',chunk=>{if(errorText.length<8192)errorText+=chunk.toString();});
      const finish=()=>{clearTimeout(timer);this.children.delete(child);};
      child.once('error',()=>{finish();reject(new HttpError(503,'Обработка аудио временно недоступна'));});
      child.once('close',code=>{finish();if(code===0)resolve(output);else reject(new HttpError(timedOut?504:422,timedOut?'Обработка заняла слишком много времени':/No such filter.*rubberband/i.test(errorText)?'Серверу требуется модуль изменения тональности':'Не удалось обработать аудиофайл'));});
      });
      if(this.sandbox && files.output) {
        const output=path.join(work,'output.part'),stat=await fsp.lstat(output);
        // Treat a compromised decoder's output as untrusted: never promote a
        // symlink to a host path into the cache served by the API.
        if(!stat.isFile() || stat.nlink!==1)throw new HttpError(422,'Некорректный результат обработки');
        await fsp.rename(output,files.output);
      }
      return result;
    } finally { await fsp.rm(work,{recursive:true,force:true}); }
  }
  enqueue(key,task) {
    if(this.closed)return Promise.reject(new HttpError(503,'Обработка остановлена'));
    if(this.tasks.has(key))return this.tasks.get(key);
    if(this.queue.length>=4)return Promise.reject(new HttpError(429,'Сервер обрабатывает другие треки. Повторите чуть позже'));
    const promise=new Promise((resolve,reject)=>{
      const item={task,resolve,reject};
      item.timer=setTimeout(()=>{const index=this.queue.indexOf(item);if(index>=0){this.queue.splice(index,1);reject(new HttpError(429,'Обработка занята. Повторите чуть позже'));}},this.maxQueueWait);
      item.timer.unref?.();this.queue.push(item);
    }).finally(()=>this.tasks.delete(key));
    this.tasks.set(key,promise); this.drain(); return promise;
  }
  async drain() {
    if(this.running)return; this.running=true;
    try {while(this.queue.length){
      const item=this.queue.shift();clearTimeout(item.timer);this.deadline=Date.now()+this.timeout;
      try{
        await this.cleanup();const result=await item.task();
        const keep=result?.key?result.key+'.mp3':null;if(keep)this.protected.add(keep);
        try{await this.cleanup();}finally{if(keep)this.protected.delete(keep);}
        if(Date.now()>this.deadline)throw new HttpError(504,'Обработка заняла слишком много времени');
        item.resolve(result);
      }catch(error){item.reject(error);}
    }}
    finally{this.running=false;}
  }
  async cleanup() {
    const files=[];
    for(const name of await fsp.readdir(this.directory)) {
      if(!/^[a-f0-9]{64}\.(mp3|json|part)$/.test(name))continue;
      const target=path.join(this.directory,name), stat=await fsp.stat(target);
      if(!stat.isFile())continue;
      const locked=this.protected.has(name);
      if(!locked&&(Date.now()-stat.mtimeMs>this.ttl||name.endsWith('.part')))await fsp.rm(target,{force:true});
      else files.push({target,size:stat.size,at:stat.mtimeMs,locked});
    }
    let size=files.reduce((sum,f)=>sum+f.size,0);
    for(const file of files.sort((a,b)=>a.at-b.at)){if(size<=this.maxBytes)break;if(file.locked)continue;await fsp.rm(file.target,{force:true});size-=file.size;}
  }
  async duration(source) {
    const raw=await this.run(this.ffprobe,['-v','error',...inputSafety,'-select_streams','a:0','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',source],undefined,{source});
    const duration=Number(raw.trim());
    if(!Number.isFinite(duration)||duration<=0||duration>7200)throw new HttpError(422,'Поддерживаются аудиозаписи длительностью до двух часов');
    return duration;
  }
  async waveform(source,hash) {
    const key=digest(`waveform-v5-key-only:${hash}`), target=path.join(this.directory,key+'.json');
    return this.enqueue(key,async()=>{
      try{const value=JSON.parse(await fsp.readFile(target,'utf8'));await fsp.utimes(target,new Date(),new Date());return value;}catch{}
      const duration=await this.duration(source), bins=480, peaks=new Float64Array(bins), sampleRate=11025;
      // Ten minutes cover normal songs for key detection; longer
      // recordings explicitly report partial analysis. The waveform is complete.
      const tempoSamples=new Float32Array(Math.ceil(Math.min(duration,600)*sampleRate));let offset=0,pending=Buffer.alloc(0);
      await this.run(this.ffmpeg,['-v','error','-nostdin','-threads','1','-filter_threads','1',...inputSafety,'-i',source,'-map','0:a:0','-vn','-ac','2','-ar',String(sampleRate),'-t','7200','-f','s16le','pipe:1'],chunk=>{
        const bytes=pending.length?Buffer.concat([pending,chunk]):chunk, length=bytes.length-(bytes.length%4);
        for(let i=0;i<length;i+=4){const left=bytes.readInt16LE(i),right=bytes.readInt16LE(i+2),sample=(Math.abs(left)>=Math.abs(right)?left:right)/32768,bin=Math.min(bins-1,Math.floor(offset/(duration*sampleRate)*bins));if(offset<tempoSamples.length)tempoSamples[offset]=sample;offset++;peaks[bin]=Math.max(peaks[bin],Math.abs(sample));}
        pending=bytes.subarray(length);
      },{source});
      const controller=new AbortController(),remaining=Math.max(1,this.deadline-Date.now());
      const deadline=setTimeout(()=>controller.abort(),remaining);
      let tonality=null;
      try{
        if(!controller.signal.aborted)tonality=await analyzeTonality(tempoSamples,{signal:controller.signal});
      }finally{clearTimeout(deadline);}
      if(controller.signal.aborted)throw new HttpError(504,'Анализ занял слишком много времени');
      const value={duration,bins,peaks:Array.from(peaks,v=>Math.round(v*10000)/10000),tempo:null,tonality,analysisDuration:tempoSamples.length/sampleRate,analysisComplete:duration<=600};
      await fsp.writeFile(target,JSON.stringify(value),{mode:0o600}); return value;
    });
  }
  async render(source,hash,{semitones,speed}) {
    const key=digest(`rubberband-v1:${hash}:${semitones}:${speed}`), name=key+'.mp3', target=path.join(this.directory,name);
    return this.enqueue(key,async()=>{
      try{const stat=await fsp.stat(target);if(stat.size){await fsp.utimes(target,new Date(),new Date());return {key,path:target,size:stat.size};}}catch{}
      const duration=await this.duration(source); if(duration/speed>7200)throw new HttpError(422,'Получившаяся запись слишком длинная');
      const disk=await fsp.statfs(this.directory); if(disk.bavail*disk.bsize<268435456)throw new HttpError(507,'Недостаточно места для обработки');
      const temp=path.join(this.directory,key+'.part'); this.protected.add(name);this.protected.add(key+'.part');
      try{
        // Rubber Band changes tempo and pitch independently; never asetrate alone.
        const filter=`rubberband=tempo=${speed}:pitch=${Math.pow(2,semitones/12)}:pitchq=quality`;
        await this.run(this.ffmpeg,['-v','error','-nostdin','-y','-threads','1','-filter_threads','1',...inputSafety,'-i',source,'-map','0:a:0','-vn','-af',filter,'-map_metadata','-1','-c:a','libmp3lame','-q:a','0','-threads','1','-fs','268435456','-f','mp3',temp],undefined,{source,output:temp});
        const stat=await fsp.stat(temp);if(!stat.size||stat.size>=268435456-65536)throw new HttpError(422,'Получившаяся запись слишком большая');
        await fsp.chmod(temp,0o600);await fsp.rename(temp,target);return {key,path:target,size:stat.size,duration:duration/speed};
      }finally{this.protected.delete(name);this.protected.delete(key+'.part');await fsp.rm(temp,{force:true}).catch(()=>{});}
    });
  }
  cachedPath(key) {if(!/^[a-f0-9]{64}$/.test(key))throw new HttpError(403,'Неверная ссылка');return path.join(this.directory,key+'.mp3');}
  close() {this.closed=true;for(const child of this.children)child.kill('SIGKILL');while(this.queue.length){const item=this.queue.shift();clearTimeout(item.timer);item.reject(new HttpError(503,'Обработка остановлена'));}}
}

export function renderSettings(body) {
  const semitones=body.semitones??0, speed=body.speed??1;
  if(!Number.isInteger(semitones)||semitones < -12||semitones>12||typeof speed!=='number'||!Number.isFinite(speed)||speed<0.5||speed>1.5)throw new HttpError(400,'Проверьте высоту и скорость');
  return {semitones,speed:Math.round(speed*100)/100};
}
