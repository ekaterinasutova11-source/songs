import crypto from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes) {
  let bits=0, value=0, result='';
  for(const byte of bytes) { value=(value<<8)|byte; bits+=8; while(bits>=5) { result+=alphabet[(value>>>(bits-5))&31]; bits-=5; } }
  if(bits) result+=alphabet[(value<<(5-bits))&31];
  return result;
}
function decode32(secret) {
  if(typeof secret!=='string'||!/^[A-Z2-7]{16,128}$/.test(secret)) throw new Error('Invalid MFA secret');
  let bits=0,value=0; const result=[];
  for(const char of secret) { value=(value<<5)|alphabet.indexOf(char); bits+=5; if(bits>=8) { result.push((value>>>(bits-8))&255); bits-=8; } }
  return Buffer.from(result);
}
// RFC6238 SHA1 default, exposed for independent published-vector verification.
export function totp(secret, time, {digits=6, step=30}={}) {
  if(!Number.isSafeInteger(time)||time<0||![6,8].includes(digits)||!Number.isInteger(step)||step<1) throw new Error('Invalid MFA time');
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(time/1000/step)));
  const digest=crypto.createHmac('sha1',decode32(secret)).update(counter).digest();
  const offset=digest[digest.length-1]&15;
  const value=(digest.readUInt32BE(offset)&0x7fffffff)%10**digits;
  return String(value).padStart(digits,'0');
}
function failure(status=400) { const error=new Error('MFA operation unavailable'); error.status=status; return error; }
function same(a,b) { const first=Buffer.from(a),second=Buffer.from(b);return first.length===second.length&&crypto.timingSafeEqual(first,second); }

export class AccountMfa {
  constructor(db,{encryptionKey,now=Date.now}={}) {
    let key=encryptionKey;
    if(typeof key==='string') key=/^[a-fA-F0-9]{64}$/.test(key)?Buffer.from(key,'hex'):Buffer.from(key,'base64');
    if(!(key instanceof Uint8Array)||key.length!==32||typeof now!=='function') throw new Error('MFA encryption key must contain 32 bytes');
    this.key=Buffer.from(key);this.db=db;this.now=now;
    db.exec(`CREATE TABLE IF NOT EXISTS auth_mfa_state(account_id TEXT PRIMARY KEY,secret TEXT NOT NULL,last_step INTEGER NOT NULL DEFAULT -1);
      CREATE TABLE IF NOT EXISTS auth_mfa_enrollments(account_id TEXT PRIMARY KEY,secret TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS auth_mfa_recovery(account_id TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(account_id,digest));`);
  }
  id(account) { const id=typeof account==='string'?account:account?.id;if(typeof id!=='string'||!id||id.length>200)throw failure();return id; }
  time() { const time=this.now();if(!Number.isSafeInteger(time)||time<0)throw failure();return time; }
  transaction(action) {
    this.db.exec('SAVEPOINT auth_mfa_operation');
    try { const result=action();this.db.exec('RELEASE auth_mfa_operation');return result; }
    catch(error) { this.db.exec('ROLLBACK TO auth_mfa_operation');this.db.exec('RELEASE auth_mfa_operation');throw error; }
  }
  encrypt(id,secret) {
    const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',this.key,nonce);
    cipher.setAAD(Buffer.from(`songs-mfa-v1:${id}`));
    const encrypted=Buffer.concat([cipher.update(secret,'ascii'),cipher.final()]);
    return ['v1',nonce.toString('base64url'),cipher.getAuthTag().toString('base64url'),encrypted.toString('base64url')].join(':');
  }
  decrypt(id,value) {
    try {
      const [version,iv,tag,encrypted,...extra]=value.split(':');
      if(version!=='v1'||extra.length)throw failure();
      const nonce=Buffer.from(iv,'base64url'),authTag=Buffer.from(tag,'base64url');
      if(nonce.length!==12||authTag.length!==16)throw failure();
      const cipher=crypto.createDecipheriv('aes-256-gcm',this.key,nonce);cipher.setAAD(Buffer.from(`songs-mfa-v1:${id}`));cipher.setAuthTag(authTag);
      const result=Buffer.concat([cipher.update(Buffer.from(encrypted,'base64url')),cipher.final()]).toString('ascii');decode32(result);return result;
    } catch { throw failure(); }
  }
  enabled(account) { return !!this.db.prepare('SELECT 1 FROM auth_mfa_state WHERE account_id=?').get(this.id(account)); }
  startEnrollment(account) {
    const id=this.id(account);
    return this.transaction(()=> {
      if(this.enabled(id))throw failure(409);
      const secret=base32(crypto.randomBytes(20));
      this.db.prepare('INSERT INTO auth_mfa_enrollments(account_id,secret,expires) VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET secret=excluded.secret,expires=excluded.expires').run(id,this.encrypt(id,secret),this.time()+600000);
      const label=typeof account==='object'?(account.email||account.nickname||id):id;
      const otpauthUri=`otpauth://totp/${encodeURIComponent(`Сад звука:${label}`)}?secret=${secret}&issuer=${encodeURIComponent('Сад звука')}&algorithm=SHA1&digits=6&period=30`;
      return {secret,otpauthUri};
    });
  }
  matchingStep(secret,code,previous=-1) {
    if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;
    const step=Math.floor(this.time()/30000);let accepted=null;
    for(const delta of [-1,0,1]) {
      const candidate=step+delta;
      if(candidate>=0&&same(totp(secret,candidate*30000),code)&&candidate>previous) accepted=candidate;
    }
    return accepted;
  }
  recoveryDigest(id,code) {
    if(typeof code!=='string'||code.length>64)return null;
    const normal=code.replaceAll('-','').toLowerCase();
    if(!/^[a-f0-9]{32}$/.test(normal))return null;
    return crypto.createHmac('sha256',this.key).update(`songs-mfa-recovery-v1:${id}:${normal}`).digest('hex');
  }
  confirmEnrollment(account,code) {
    const id=this.id(account);
    return this.transaction(()=> {
      if(this.enabled(id))throw failure(409);
      const pending=this.db.prepare('SELECT secret,expires FROM auth_mfa_enrollments WHERE account_id=?').get(id);
      if(!pending||pending.expires<=this.time())throw failure();
      const secret=this.decrypt(id,pending.secret),step=this.matchingStep(secret,code);
      if(step===null)throw failure();
      this.db.prepare('INSERT INTO auth_mfa_state(account_id,secret,last_step) VALUES(?,?,?)').run(id,this.encrypt(id,secret),step);
      this.db.prepare('DELETE FROM auth_mfa_recovery WHERE account_id=?').run(id);
      const codes=[];
      for(let i=0;i<10;i++) {
        const value=crypto.randomBytes(16).toString('hex'),code=value.match(/.{4}/g).join('-');
        this.db.prepare('INSERT INTO auth_mfa_recovery(account_id,digest) VALUES(?,?)').run(id,this.recoveryDigest(id,code));codes.push(code);
      }
      this.db.prepare('DELETE FROM auth_mfa_enrollments WHERE account_id=?').run(id);
      return codes;
    });
  }
  consume(id,code) {
    const state=this.db.prepare('SELECT secret,last_step FROM auth_mfa_state WHERE account_id=?').get(id);
    if(!state)return false;
    // Validate encryption even for recovery; wrong key must fail closed.
    const secret=this.decrypt(id,state.secret),step=this.matchingStep(secret,code,state.last_step);
    if(step!==null) {
      return this.db.prepare('UPDATE auth_mfa_state SET last_step=? WHERE account_id=? AND last_step<?').run(step,id,step).changes===1;
    }
    const digest=this.recoveryDigest(id,code);
    if(digest===null)return false;
    return this.db.prepare('DELETE FROM auth_mfa_recovery WHERE account_id=? AND digest=?').run(id,digest).changes===1;
  }
  verify(account,code) { const id=this.id(account);return this.transaction(()=>this.consume(id,code)); }
  disable(account,code) {
    const id=this.id(account);
    return this.transaction(()=> {
      if(!this.consume(id,code))return false;
      this.db.prepare('DELETE FROM auth_mfa_state WHERE account_id=?').run(id);
      this.db.prepare('DELETE FROM auth_mfa_recovery WHERE account_id=?').run(id);
      this.db.prepare('DELETE FROM auth_mfa_enrollments WHERE account_id=?').run(id);
      return true;
    });
  }
  setup(account) { return this.startEnrollment(account); }
  confirm(account,code) { return this.confirmEnrollment(account,code); }
}


