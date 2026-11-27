import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AccountMfa, totp } from '../migration/account-mfa.mjs';
const account={id:'fixture-owner',email:'fixture@example.test',nickname:'Fixture'};
function fixture(t) {
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());let now=1700000000000;
 const key=crypto.randomBytes(32), mfa=new AccountMfa(db,{encryptionKey:key,now:()=>now});
 return {db,key,mfa,get now(){return now;},advance(value){now+=value;}};
}
function enroll(f){const setup=f.mfa.startEnrollment(account);const recovery=f.mfa.confirmEnrollment(account,totp(setup.secret,f.now));return {...setup,recovery};}
test('RFC6238 SHA1 published eight-digit vectors',()=>{
 const secret='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
 for(const [seconds,expected] of [[59,'94287082'],[1111111109,'07081804'],[1111111111,'14050471'],[1234567890,'89005924'],[2000000000,'69279037'],[20000000000,'65353130']])assert.equal(totp(secret,seconds*1000,{digits:8}),expected);
});
test('enrollment stores only authenticated ciphertext and recovery digests; full lifecycle',t=>{
 const f=fixture(t),{secret,recovery,otpauthUri}=enroll(f);
 assert.match(otpauthUri,/^otpauth:\/\/totp\//);assert.equal(recovery.length,10);assert.equal(new Set(recovery).size,10);assert.equal(f.mfa.enabled(account),true);
 const stored=f.db.prepare('SELECT secret FROM auth_mfa_state').get().secret;assert.equal(stored.includes(secret),false);
 for(const row of f.db.prepare('SELECT digest FROM auth_mfa_recovery').all()){assert.match(row.digest,/^[a-f0-9]{64}$/);assert.equal(recovery.includes(row.digest),false);}
 assert.equal(f.mfa.verify(account,totp(secret,f.now)),false);f.advance(30000);
 const code=totp(secret,f.now);assert.equal(f.mfa.verify(account,code),true);assert.equal(f.mfa.verify(account,code),false);
 assert.equal(f.mfa.verify(account,recovery[0]),true);assert.equal(f.mfa.verify(account,recovery[0]),false);
 assert.equal(f.mfa.disable(account,'wrong'),false);assert.equal(f.mfa.enabled(account),true);
 assert.equal(f.mfa.disable(account,recovery[1]),true);assert.equal(f.mfa.enabled(account),false);assert.equal(f.mfa.verify(account,recovery[2]),false);
});
test('pending enrollment expires and enabled account cannot replace its authenticator',t=>{
 const f=fixture(t),setup=f.mfa.startEnrollment(account);f.advance(600000);
 assert.throws(()=>f.mfa.confirmEnrollment(account,totp(setup.secret,f.now)),/MFA operation unavailable/);
 enroll(f);assert.throws(()=>f.mfa.startEnrollment(account),e=>e.status===409);assert.throws(()=>f.mfa.confirmEnrollment(account,'000000'),e=>e.status===409);
});
test('required key, wrong key and modified authentication tag fail closed without secrets',t=>{
 const f=fixture(t);assert.throws(()=>new AccountMfa(f.db),/encryption key/);assert.throws(()=>new AccountMfa(f.db,{encryptionKey:Buffer.alloc(31)}),/encryption key/);
 const {secret,recovery}=enroll(f);f.advance(30000);
 const wrong=new AccountMfa(f.db,{encryptionKey:crypto.randomBytes(32),now:()=>f.now});
 assert.throws(()=>wrong.verify(account,totp(secret,f.now)),e=>e.message==='MFA operation unavailable');assert.throws(()=>wrong.verify(account,recovery[0]));
 const row=f.db.prepare('SELECT secret FROM auth_mfa_state').get(),parts=row.secret.split(':');parts[2]=Buffer.alloc(16).toString('base64url');f.db.prepare('UPDATE auth_mfa_state SET secret=?').run(parts.join(':'));
 assert.throws(()=>f.mfa.verify(account,recovery[0]),/MFA operation unavailable/);
});
test('window accepts adjacent step once and rejects out-of-window/replayed codes',t=>{
 const f=fixture(t),{secret}=enroll(f);f.advance(90000);
 assert.equal(f.mfa.verify(account,totp(secret,f.now-60000)),false);
 assert.equal(f.mfa.verify(account,totp(secret,f.now-30000)),true);
 assert.equal(f.mfa.verify(account,totp(secret,f.now-30000)),false);
 assert.equal(f.mfa.verify(account,totp(secret,f.now+30000)),true);
 assert.equal(f.mfa.verify(account,totp(secret,f.now)),false);
});
test('outer transaction rollback also rolls back recovery consumption and state',t=>{
 const f=fixture(t),{secret,recovery}=enroll(f);f.advance(30000);
 f.db.exec('BEGIN');assert.equal(f.mfa.verify(account,recovery[0]),true);f.db.exec('ROLLBACK');assert.equal(f.mfa.verify(account,recovery[0]),true);
 f.db.exec('BEGIN');assert.equal(f.mfa.disable(account,recovery[1]),true);f.db.exec('ROLLBACK');assert.equal(f.mfa.enabled(account),true);
 assert.equal(f.mfa.verify(account,totp(secret,f.now)),true);
});
test('enrollment collision rolls back partial activation and never stores duplicate codes',t=>{
 const f=fixture(t),setup=f.mfa.startEnrollment(account),original=crypto.randomBytes;
 crypto.randomBytes=size=>size===16?Buffer.alloc(16):original(size);
 try{assert.throws(()=>f.mfa.confirmEnrollment(account,totp(setup.secret,f.now)));}finally{crypto.randomBytes=original;}
 assert.equal(f.mfa.enabled(account),false);assert.equal(f.db.prepare('SELECT count(*) AS n FROM auth_mfa_recovery').get().n,0);
 assert.equal(f.mfa.confirmEnrollment(account,totp(setup.secret,f.now)).length,10);
});
test('account binding authenticates ciphertext and recovery cannot cross accounts',t=>{
 const f=fixture(t),{recovery}=enroll(f),other={id:'another-owner'};
 assert.equal(f.mfa.verify(other,recovery[0]),false);
 const setup=f.mfa.startEnrollment(other);f.mfa.confirmEnrollment(other,totp(setup.secret,f.now));assert.equal(f.mfa.verify(other,recovery[0]),false);
 const first=f.db.prepare('SELECT secret FROM auth_mfa_state WHERE account_id=?').get(account.id).secret;
 f.db.prepare('UPDATE auth_mfa_state SET secret=? WHERE account_id=?').run(first,other.id);assert.throws(()=>f.mfa.verify(other,'000000'),/MFA operation unavailable/);
});
test('invalid code/time bounds do not mutate verification state',t=>{
 const f=fixture(t),{recovery}=enroll(f);
 for(const code of [null,123456,'1'.repeat(100000),'12345','１２３４５６',{},'--'])assert.equal(f.mfa.verify(account,code),false);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM auth_mfa_recovery').get().n,10);
 assert.throws(()=>totp('GEZDGNBVGY3TQOJQ',-1));assert.throws(()=>totp('GEZDGNBVGY3TQOJQ',Infinity));assert.equal(f.mfa.verify(account,recovery[0]),true);
});

