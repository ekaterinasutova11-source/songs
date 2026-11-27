import {Transform} from 'node:stream';
import {HttpError} from './local-store.mjs';
const MiB=1048576,GiB=1024*MiB;
export const DEFAULT_QUOTAS={apiMinute:180,apiSecond:10,globalApiRate:50,globalApiBurst:100,mediaMinute:600,mediaSecond:20,mediaActive:6,downloadActive:2,globalMedia:40,transferRate:4*MiB,studentHour:2*GiB,studentDay:8*GiB,teacherHour:4*GiB,teacherDay:16*GiB};
export function limited(code='RATE_LIMIT',retryAfter=1){const e=new HttpError(429,'Слишком много запросов. Подождите и повторите.',code);e.retryAfter=Math.max(1,Math.ceil(retryAfter));return e;}
export class Quotas {
 constructor(db,{now=Date.now,enabled=true,...options}={}){
  this.db=db;this.now=now;this.enabled=enabled;this.options={...DEFAULT_QUOTAS,...options};this.active=new Map();this.globalMedia=0;this.heavy=0;this.nextByte=new Map();this.globalTokens=this.options.globalApiBurst;this.globalAt=now();this.cleanupAt=0;
  for(const value of Object.values(this.options))if(!Number.isSafeInteger(value)||value<=0)throw new Error('Invalid quota configuration');
  db.exec('CREATE TABLE IF NOT EXISTS quota_usage(principal TEXT NOT NULL,kind TEXT NOT NULL,bucket INTEGER NOT NULL,value INTEGER NOT NULL,PRIMARY KEY(principal,kind,bucket)); CREATE INDEX IF NOT EXISTS quota_bucket ON quota_usage(bucket);');
 }
 sum(principal,kind,ms){return this.db.prepare('SELECT COALESCE(SUM(value),0) AS n FROM quota_usage WHERE principal=? AND kind=? AND bucket>=?').get(principal,kind,Math.floor((this.now()-ms)/1000)*1000).n;}
 add(principal,kind,n){const bucket=Math.floor(this.now()/1000)*1000;this.db.prepare('INSERT INTO quota_usage(principal,kind,bucket,value) VALUES(?,?,?,?) ON CONFLICT(principal,kind,bucket) DO UPDATE SET value=value+excluded.value').run(principal,kind,bucket,n);if(this.now()>this.cleanupAt){this.db.prepare('DELETE FROM quota_usage WHERE bucket<?').run(this.now()-2*86400000);this.cleanupAt=this.now()+60000;}}
 globalRequest(){
  if(!this.enabled)return;
  const o=this.options,now=this.now();this.globalTokens=Math.min(o.globalApiBurst,this.globalTokens+(now-this.globalAt)*o.globalApiRate/1000);this.globalAt=now;
  if(this.globalTokens<1)throw limited('GLOBAL_API');this.globalTokens--;
 }
 request(principal,kind='api',{global=true}={}){
  if(!this.enabled)return;
  const o=this.options;
  if(this.sum(principal,kind,60000)>=(kind==='api'?o.apiMinute:o.mediaMinute))throw limited(kind.toUpperCase()+'_MINUTE',60);
  if(this.sum(principal,kind,1000)>=(kind==='api'?o.apiSecond:o.mediaSecond))throw limited(kind.toUpperCase()+'_SECOND');
  if(kind==='api'&&global)this.globalRequest();
  this.add(principal,kind,1);
 }
 open(principal,teacher,download=false){
  if(!this.enabled)return ()=>{};
  const active=this.active.get(principal)||{media:0,downloads:0};
  if(active.media>=this.options.mediaActive||this.globalMedia>=this.options.globalMedia||(download&&active.downloads>=this.options.downloadActive))throw limited('MEDIA_CONCURRENT');
  this.checkBytes(principal,teacher,0);
  active.media++;if(download)active.downloads++;this.active.set(principal,active);this.globalMedia++;
  let done=false;return ()=>{if(done)return;done=true;active.media--;if(download)active.downloads--;this.globalMedia--;if(!active.media){this.active.delete(principal);this.nextByte.delete(principal);}};
 }
 checkBytes(principal,teacher,n){
  const hour=teacher?this.options.teacherHour:this.options.studentHour,day=teacher?this.options.teacherDay:this.options.studentDay;
  if(this.sum(principal,'bytes',3600000)+Math.max(n,1)>hour||this.sum(principal,'bytes',86400000)+Math.max(n,1)>day)throw limited('TRANSFER_QUOTA',60);
 }
 meter(principal,teacher,recheck,{chargeBytes=true}={}){
  const self=this;let timer;const stream=new Transform({transform(chunk,encoding,done){
   try{
    recheck?.();if(!self.enabled){done(null,chunk);return;}
    if(chargeBytes)self.checkBytes(principal,teacher,chunk.length);
    const now=self.now(),scheduled=Math.max(now,self.nextByte.get(principal)||now);self.nextByte.set(principal,scheduled+chunk.length*1000/self.options.transferRate);
    const send=()=>{timer=null;try{recheck?.();if(chargeBytes){self.checkBytes(principal,teacher,chunk.length);self.add(principal,'bytes',chunk.length);}done(null,chunk);}catch(e){done(e);}};
    const delay=scheduled-now;if(delay>0)timer=setTimeout(send,delay);else send();
   }catch(e){done(e);}
  },destroy(error,done){if(timer)clearTimeout(timer);done(error);}});return stream;
 }
 acquireHeavy(){if(this.heavy>=1)throw limited('AUDIO_BUSY',2);this.heavy++;let done=false;return ()=>{if(!done){done=true;this.heavy--;}};}
}
