import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import {createApp,checkedUploadSize} from '../migration/server.mjs';
import {Store,digest} from '../migration/local-store.mjs';
import {Quotas} from '../migration/quotas.mjs';
import {totp} from '../migration/account-mfa.mjs';

async function fixture(options={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'songs-accounts-'));let clock=1700000000000;const mail=[];
 const app=createApp({directory:dir,teacherKey:'teacher',signingKey:'fixture-secret',baseUrl:'https://sadzvuka.ru',readOnly:false,now:()=>clock,rateLimits:false,authOptions:{sendEmail:async m=>mail.push(m),requireTeacherMfa:true},...options});
 for(const id of ['a','b','g'])app.store.db.prepare('INSERT INTO folders(id,name,key) VALUES(?,?,?)').run(id,id,'key-'+id);
 app.store.transaction(()=>{app.store.setMembers('g','duet',['a']);for(const id of ['a','b','g'])app.store.saveFile(id,'song.mp3',app.store.putBytes(Buffer.from('0123456789')));});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${app.server.address().port}`;
 async function call(route,body,headers={}){
  const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual'});
  const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}
  return {status:response.status,data,headers:response.headers};
 }
 const api=(action,body={},headers={})=>call('/api',{action,...body},headers);
 async function login(email='student@example.test',client='native'){
  const start=await call('/auth/email/start',{email,client,nickname:'Ученик'});assert.equal(start.status,200);
  const last=mail.at(-1);return call('/auth/email/verify',{challengeId:start.data.challengeId,code:last.code,client});
 }
 const native=u=>({Authorization:'Bearer '+u.data.sessionToken});
 const media=href=>base+new URL(href).pathname+new URL(href).search;
 return {...app,dir,call,api,login,native,media,mail,advance:n=>clock+=n,close:async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));app.store.close();fs.rmSync(dir,{recursive:true,force:true});}};
}

test('production default permits existing teacher browser/native sessions without separate OTP and preserves student isolation',async()=>{
 const f=await fixture({authOptions:{}});try{
  const owner=f.accounts.identity('yandex','fixture-owner','owner@example.test','Owner');
  f.store.db.prepare("UPDATE accounts SET role='teacher' WHERE id=?").run(owner.id);
  const teacher=f.accounts.account(owner.id),responses=[];
  for(const client of ['web','native']){
   const issued=f.accounts.issue(teacher,client,{setHeader:(name,value)=>responses.push(value)});
   const headers=client==='native'?{Authorization:'Bearer '+issued.sessionToken}:{Cookie:responses.at(-1).split(';')[0],Origin:'https://sadzvuka.ru','X-CSRF-Token':issued.csrfToken};
   assert.equal(issued.mfaRequired,false);assert.equal(issued.mfaEnabled,false);
   const session=await f.call('/auth/session',undefined,headers);assert.equal(session.data.mfaRequired,false);
   const library=await f.api('library',{},headers);assert.equal(library.status,200);assert.equal(library.data.role,'teacher');assert.equal(library.data.students.length,3);
   const ticket=await f.api('url',{folder:'a',name:'song.mp3'},headers);assert.equal(ticket.status,200);assert.equal((await fetch(f.media(ticket.data.href),{headers:{Range:'bytes=0-1'}})).status,206);
   assert.equal((await f.call('/auth/mfa/setup',{},headers)).status,404);
  }
  const student=f.accounts.identity('yandex','fixture-student','student@example.test','Student');
  const issued=f.accounts.issue(student,'native',{setHeader:()=>{}}),headers={Authorization:'Bearer '+issued.sessionToken};
  assert.deepEqual((await f.api('library',{},headers)).data.students,[]);
  assert.equal((await f.api('listAccounts',{},headers)).status,403);
  assert.equal((await f.api('library',{key:'teacher'})).status,200);
 }finally{await f.close();}
});

test('unconfigured providers stay disabled, new verified account has no space and no teacher rights',async()=>{
 const f=await fixture({authOptions:{}});try{
  const session=await f.call('/auth/session');assert.deepEqual(session.data.capabilities,{email:false,yandex:false});assert.equal(session.data.authenticated,false);
  const start=await f.call('/auth/email/start',{email:'a@example.test',client:'native'});assert.equal(start.status,503);assert.equal(start.data.code,'AUTH_PROVIDER_UNAVAILABLE');
  assert.equal((await f.api('library',{key:'teacher'})).status,200);
 }finally{await f.close();}
 const g=await fixture();try{const u=await g.login();assert.equal(u.data.user.role,'student');const library=await g.api('library',{},g.native(u));assert.deepEqual(library.data.students,[]);assert.deepEqual(library.data.ownIds,[]);assert.equal((await g.api('createStudent',{name:'bad'},g.native(u))).status,403);}finally{await g.close();}
});

test('email codes expire, are one-use, client-bound, attempt-limited, and resend is throttled',async()=>{
 const f=await fixture();try{
  let s=await f.call('/auth/email/start',{email:'a@example.test',client:'native'});const code=f.mail.at(-1).code;
  assert.equal((await f.call('/auth/email/start',{email:'a@example.test',client:'native'})).status,429);
  assert.equal((await f.call('/auth/email/verify',{challengeId:s.data.challengeId,code,client:'web'})).status,401);
  const good=await f.call('/auth/email/verify',{challengeId:s.data.challengeId,code,client:'native'});assert.equal(good.status,200);
  assert.equal((await f.call('/auth/email/verify',{challengeId:s.data.challengeId,code,client:'native'})).status,401);
  f.advance(60001);s=await f.call('/auth/email/start',{email:'a@example.test',client:'native'});
  for(let n=0;n<5;n++)assert.equal((await f.call('/auth/email/verify',{challengeId:s.data.challengeId,code:'wrong',client:'native'})).status,401);
  assert.equal((await f.call('/auth/email/verify',{challengeId:s.data.challengeId,code:f.mail.at(-1).code,client:'native'})).status,401);
  f.advance(60001);s=await f.call('/auth/email/start',{email:'b@example.test',client:'native'});f.advance(600001);
  assert.equal((await f.call('/auth/email/verify',{challengeId:s.data.challengeId,code:f.mail.at(-1).code,client:'native'})).status,401);
 }finally{await f.close();}
});

test('web cookie is HttpOnly Secure host-only; POST requires CSRF and allowed Origin, bearer does not',async()=>{
 const f=await fixture();try{
  const u=await f.login('web@example.test','web'),set=u.headers.get('set-cookie');assert.match(set,/^__Host-session=/);for(const flag of ['Secure','HttpOnly','SameSite=Lax','Path=/'])assert.ok(set.includes(flag));assert.ok(!set.includes('Domain='));assert.equal(u.data.sessionToken,undefined);
  const Cookie=set.split(';')[0],headers={Cookie,Origin:'https://sadzvuka.ru','X-CSRF-Token':u.data.csrfToken};
  assert.equal((await f.api('library',{}, {Cookie})).status,403);
  assert.equal((await f.api('library',{},headers)).status,200);
  assert.equal((await f.api('library',{}, {...headers,Origin:'https://evil.example'})).status,403);
  const logged=await f.call('/auth/logout',{},headers);assert.equal(logged.status,200);
  const ended=await f.call('/auth/session',undefined,{Cookie});assert.equal(ended.status,200);assert.equal(ended.data.authenticated,false);assert.match(ended.headers.get('set-cookie'),/Max-Age=0/);
  const native=await f.login('native@example.test');assert.equal((await f.api('library',{},f.native(native))).status,200);
 }finally{await f.close();}
});

test('owner requires verified account plus legacy teacher proof and rotates all old sessions',async()=>{
 const f=await fixture();try{
  assert.equal((await f.api('claimOwner',{key:'teacher'})).status,403);
  const u=await f.login('owner@example.test');const bad=await f.api('claimOwner',{key:'key-a'},f.native(u));assert.equal(bad.status,403);
  const claim=await f.api('claimOwner',{key:'teacher'},f.native(u));assert.equal(claim.status,200);assert.equal(claim.data.user.role,'teacher');assert.ok(claim.data.sessionToken);
  assert.equal((await f.api('library',{},f.native(u))).status,401);
  assert.equal(claim.data.mfaRequired,true);assert.equal((await f.api('listAccounts',{},f.native(claim))).data.code,'MFA_REQUIRED');
  const setup=await f.call('/auth/mfa/setup',{},f.native(claim));assert.equal(setup.status,200);assert.match(setup.data.otpauthUri,/^otpauth:\/\//);
  const confirmed=await f.call('/auth/mfa/confirm',{code:totp(setup.data.secret,f.accounts.now())},f.native(claim));assert.equal(confirmed.status,200);assert.equal(confirmed.data.recoveryCodes.length,10);assert.equal(confirmed.data.mfaRequired,false);
  assert.equal((await f.api('listAccounts',{},f.native(confirmed))).data.accounts.length,1);
  assert.equal((await f.call('/auth/session',undefined,f.native(claim))).status,401);
  const other=await f.login('other@example.test');assert.equal((await f.api('claimOwner',{key:'teacher'},f.native(other))).status,409);
 }finally{await f.close();}
});

test('multi-space binding inherits groups, preserves legacy preferences; revoke/archive cannot revive old media',async()=>{
 const f=await fixture();try{
  f.store.savePreferences(digest('key-a'),'spacious');const u=await f.login(),h=f.native(u),id=u.data.user.id;
  assert.equal((await f.api('bindAccountSpaces',{key:'teacher',accountId:id,folderIds:['a','b']})).status,200);
  const library=await f.api('library',{},h);assert.deepEqual(library.data.students.map(s=>s.id).sort(),['a','b','g']);assert.equal(library.data.preferences.readingFont,'spacious');assert.ok(library.data.students.every(s=>s.key===undefined));
  const ticket=(await f.api('url',{folder:'g',name:'song.mp3'},h)).data.href;
  assert.equal((await fetch(f.media(ticket),{headers:{Range:'bytes=1-3'}})).status,206);
  await f.api('archiveStudent',{key:'teacher',folder:'a'});assert.notEqual((await fetch(f.media(ticket))).status,200);
  await f.api('restoreStudent',{key:'teacher',folder:'a'});assert.notEqual((await fetch(f.media(ticket))).status,200);
  const fresh=(await f.api('url',{folder:'g',name:'song.mp3'},h)).data.href;
  const sessions=await f.call('/auth/sessions',undefined,h);assert.equal(sessions.data.sessions.length,1);
  await f.call('/auth/sessions/revoke',{sessionId:sessions.data.sessions[0].id},h);
  assert.equal((await fetch(f.media(fresh))).status,401);
  assert.equal((await f.api('library',{},h)).status,401);
 }finally{await f.close();}
});

test('legacy group removal removes stale matching account grant, retains unrelated group-only accounts',async()=>{
 const f=await fixture();try{
  const member=await f.login('member@example.test'),groupOnly=await f.login('group@example.test');
  await f.api('bindAccountSpaces',{key:'teacher',accountId:member.data.user.id,folderIds:['a','g']});
  await f.api('bindAccountSpaces',{key:'teacher',accountId:groupOnly.data.user.id,folderIds:['g']});
  await f.api('setSpaceMembers',{key:'teacher',folder:'g',kind:'duet',members:[]});
  assert.deepEqual((await f.api('library',{},f.native(member))).data.students.map(s=>s.id),['a']);
  assert.deepEqual((await f.api('library',{},f.native(groupOnly))).data.students.map(s=>s.id),['g']);
  assert.equal((await f.api('url',{folder:'b',name:'song.mp3'},f.native(member))).status,403);
 }finally{await f.close();}
});

test('individual ownership is unique and persistent legacy link cannot bypass revoke or disabled account',async()=>{
 const f=await fixture();try{
  const first=await f.login('first@example.test'),other=await f.login('second@example.test');
  await f.api('bindAccountSpaces',{key:'teacher',accountId:first.data.user.id,folderIds:['a']});
  const conflict=await f.api('bindAccountSpaces',{key:'teacher',accountId:other.data.user.id,folderIds:['a']});assert.equal(conflict.status,409);assert.equal(conflict.data.code,'INDIVIDUAL_ALREADY_LINKED');
  const ticket=(await f.api('url',{key:'key-a',folder:'g',name:'song.mp3'})).data.href;
  await f.api('bindAccountSpaces',{key:'teacher',accountId:first.data.user.id,folderIds:[]});
  assert.equal((await f.api('library',{key:'key-a'})).status,403);assert.notEqual((await fetch(f.media(ticket))).status,200);
  await f.api('bindAccountSpaces',{key:'teacher',accountId:first.data.user.id,folderIds:['a']});assert.notEqual((await fetch(f.media(ticket))).status,200);
  assert.equal((await f.api('bindAccountSpaces',{key:'teacher',accountId:other.data.user.id,folderIds:['a']})).status,409);
  f.store.db.prepare('UPDATE accounts SET disabled=1 WHERE id=?').run(first.data.user.id);
  assert.notEqual((await f.api('library',{key:'key-a'})).status,200);assert.equal((await f.api('library',{},f.native(first))).status,401);
 }finally{await f.close();}
});

test('archiving linked individual closes redundant group grant but retains other active individual membership',async()=>{
 const f=await fixture();try{
  const u=await f.login();await f.api('bindAccountSpaces',{key:'teacher',accountId:u.data.user.id,folderIds:['a','b','g']});
  await f.api('archiveStudent',{key:'teacher',folder:'a'});
  assert.deepEqual((await f.api('library',{},f.native(u))).data.students.map(s=>s.id),['b']);
  await f.api('restoreStudent',{key:'teacher',folder:'a'});
  await f.api('setSpaceMembers',{key:'teacher',folder:'g',kind:'duet',members:['a','b']});
  await f.api('bindAccountSpaces',{key:'teacher',accountId:u.data.user.id,folderIds:['a','b','g']});
  await f.api('archiveStudent',{key:'teacher',folder:'a'});
  assert.deepEqual((await f.api('library',{},f.native(u))).data.students.map(s=>s.id).sort(),['b','g']);
 }finally{await f.close();}
});

test('teacher new session requires MFA, recovery rotates token, and failed MFA attempts persist per account',async()=>{
 const f=await fixture();try{
  const owner=await f.login('owner@example.test');const claim=await f.api('claimOwner',{key:'teacher'},f.native(owner));
  const setup=await f.call('/auth/mfa/setup',{},f.native(claim));
  const confirmed=await f.call('/auth/mfa/confirm',{code:totp(setup.data.secret,f.accounts.now())},f.native(claim));
  f.advance(60001);const again=await f.login('owner@example.test');assert.equal(again.data.mfaRequired,true);assert.equal(again.data.mfaEnabled,true);
  assert.equal((await f.api('library',{},f.native(again))).data.code,'MFA_REQUIRED');
  const recovery=await f.call('/auth/mfa/verify',{code:confirmed.data.recoveryCodes[0]},f.native(again));assert.equal(recovery.status,200);assert.equal(recovery.data.mfaRequired,false);assert.equal((await f.api('library',{},f.native(recovery))).status,200);
  assert.equal((await f.call('/auth/session',undefined,f.native(again))).status,401);
  assert.equal((await f.call('/auth/mfa/verify',{code:confirmed.data.recoveryCodes[0]},f.native(recovery))).status,403);
  for(let n=0;n<2;n++)assert.equal((await f.call('/auth/mfa/verify',{code:'invalid'},f.native(recovery))).status,403);
  const limit=await f.call('/auth/mfa/verify',{code:confirmed.data.recoveryCodes[1]},f.native(recovery));assert.equal(limit.status,429);assert.equal(limit.data.code,'MFA_RETRY');
  assert.equal((await f.api('library',{},f.native(recovery))).status,200);
 }finally{await f.close();}
});

test('SMTP burst is global and daily uploads persist beyond the hourly window',async()=>{
 const f=await fixture();try{
  for(let i=0;i<20;i++)assert.equal((await f.call('/auth/email/start',{email:`limit${i}@example.test`,client:'native'})).status,200);
  assert.equal((await f.call('/auth/email/start',{email:'extra@example.test',client:'native'})).data.code,'EMAIL_PROVIDER_LIMIT');
  f.advance(300001);assert.equal((await f.call('/auth/email/start',{email:'extra@example.test',client:'native'})).status,200);
  const started=Date.now()-2*3600000;
  for(let i=0;i<200;i++)f.store.db.prepare('INSERT INTO used_uploads(nonce,expires,principal,started,bytes,active) VALUES(?,?,?,?,?,0)').run('past-'+i,Date.now()-3600000,'quota-principal',started,1);
  const limits={windowMs:3600000,activeLeaseMs:300000,globalConcurrent:4,principalConcurrent:2,globalRequests:240,principalRequests:60,globalBytes:8589934592,principalBytes:2147483648};
  assert.throws(()=>f.store.claimUpload({nonce:'new',expires:Date.now()+10000,principal:'quota-principal'},1,limits),e=>e.code==='UPLOAD_DAY');
 }finally{await f.close();}
});

test('invitations are teacher-only, one-use, expiring; links are keyless and aliases remain',async()=>{
 const f=await fixture();try{
  const u=await f.login(),h=f.native(u);
  assert.equal((await f.api('createInvitation',{folderIds:['a']},h)).status,403);
  assert.equal((await f.api('createInvitation',{key:'teacher',folderIds:['a'],expiresIn:60})).status,400);
  const invite=await f.api('createInvitation',{key:'teacher',folderIds:['a'],expiresIn:60,targetEmail:u.data.user.email});assert.equal(invite.status,200);
  assert.equal((await f.api('acceptInvitation',{invitationCode:invite.data.invitationCode},h)).status,200);
  assert.equal((await f.api('acceptInvitation',{invitationCode:invite.data.invitationCode},h)).status,403);
  const link=(await f.api('spaceLink',{folder:'a'},h)).data.href;assert.match(link,/^https:\/\/sadzvuka.ru\/#\/space\//);assert.ok(!link.includes('key-a'));
  const expired=await f.api('createInvitation',{key:'teacher',folderIds:['b'],expiresIn:60,targetAccountId:u.data.user.id});f.advance(60001);assert.equal((await f.api('acceptInvitation',{invitationCode:expired.data.invitationCode},h)).status,403);
 }finally{await f.close();}
});

test('1 GiB upload bound rejects overflow without allocation; oversized headers and stale overwrite tickets fail before upload',async()=>{
 const cap=1073741824;assert.equal(checkedUploadSize(cap-64,64),cap);assert.throws(()=>checkedUploadSize(cap,1),e=>e.status===413);assert.throws(()=>checkedUploadSize(0,1,cap+1));
 const f=await fixture();try{
  const response=await f.api('uploadUrl',{key:'teacher',folder:'a',name:'song.mp3',overwrite:true});assert.equal(response.status,200);
  const huge=(await f.api('uploadUrl',{key:'teacher',folder:'a',name:'huge.bin'})).data.href;
  const oversized=await new Promise((resolve,reject)=>{const request=http.request(f.media(huge),{method:'PUT',headers:{'Content-Length':String(cap+1)}},res=>{res.resume();res.on('end',()=>{resolve(res.statusCode);request.destroy();});});request.on('error',reject);request.end();});assert.equal(oversized,413);assert.deepEqual(fs.readdirSync(path.join(f.dir,'tmp')),[]);
  f.store.saveFile('a','song.mp3',f.store.putBytes(Buffer.from('changed')));
  const stale=await fetch(f.media(response.data.href),{method:'PUT',body:'new'});assert.equal(stale.status,409);
  assert.equal(fs.readFileSync(f.store.blobPath(f.store.file('a','song.mp3').blob),'utf8'),'changed');
 }finally{await f.close();}
});

test('additive account migration preserves old material rows/keys and native sessions/quotas survive reopen',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'songs-auth-migrate-'));let original=new Store(dir),app;
 try{
  original.db.prepare('INSERT INTO folders(id,name,key) VALUES(?,?,?)').run('legacy','Legacy','unchanged-key');original.saveFile('legacy','song.txt',original.putBytes(Buffer.from('Сохранённый текст')));
  const folder=original.db.prepare('SELECT * FROM folders').get(),files=original.db.prepare('SELECT * FROM files').all();original.close();original=null;
  const config={directory:dir,teacherKey:'teacher',signingKey:'fixture',baseUrl:'https://sadzvuka.ru',readOnly:false};app=createApp(config);
  assert.deepEqual(app.store.db.prepare('SELECT * FROM folders').get(),folder);assert.deepEqual(app.store.db.prepare('SELECT * FROM files').all(),files);
  const account=app.store.transaction(()=>app.accounts.identity('email','persist@example.test','persist@example.test','Persist'));
  app.store.transaction(()=>app.accounts.bind(account.id,['legacy']));const session=app.accounts.issue(account,'native',{setHeader(){}});app.quotas.add('account:'+account.id,'bytes',123);
  app.processor.close();app.store.close();app=null;app=createApp(config);
  assert.equal(app.accounts.session({headers:{authorization:'Bearer '+session.sessionToken}}).account.id,account.id);assert.equal(app.quotas.sum('account:'+account.id,'bytes',3600000),123);
  assert.equal(app.store.folder('legacy').key,'unchanged-key');assert.deepEqual(app.store.db.prepare('SELECT * FROM files').all(),files);assert.equal(fs.readFileSync(app.store.blobPath(files[0].blob),'utf8'),'Сохранённый текст');
 }finally{if(original)original.close();if(app){app.processor.close();app.store.close();}fs.rmSync(dir,{recursive:true,force:true});}
});

test('finishing migration requires MFA account, explicit confirmation; old keys and signed links then close',async()=>{
 const f=await fixture();try{
  const oldTicket=(await f.api('url',{key:'teacher',folder:'a',name:'song.mp3'})).data.href;
  assert.equal((await f.api('finishMigration',{key:'teacher',confirm:true})).status,403);
  const owner=await f.login('owner@example.test'),claim=await f.api('claimOwner',{key:'teacher'},f.native(owner));
  assert.equal((await f.api('finishMigration',{confirm:true},f.native(claim))).data.code,'MFA_REQUIRED');
  const setup=await f.call('/auth/mfa/setup',{},f.native(claim));const confirmed=await f.call('/auth/mfa/confirm',{code:totp(setup.data.secret,f.accounts.now())},f.native(claim));
  assert.equal((await f.api('finishMigration',{},f.native(confirmed))).status,403);
  assert.equal((await f.api('finishMigration',{confirm:true},f.native(confirmed))).status,200);
  assert.equal((await f.api('library',{key:'teacher'})).data.code,'ACCOUNT_REQUIRED');assert.equal((await fetch(f.media(oldTicket))).status,401);
  assert.equal((await f.api('library',{},f.native(confirmed))).status,200);assert.equal((await f.call('/auth/session',undefined,f.native(confirmed))).data.legacyAllowed,false);
 }finally{await f.close();}
});

test('invitation recipient mismatch cannot consume grant; SMTP monthly budget rolls 31 days across restarts',async()=>{
 const f=await fixture();try{
  const intended=await f.login('intended@example.test'),other=await f.login('other@example.test');
  const invite=await f.api('createInvitation',{key:'teacher',folderIds:['a'],targetEmail:intended.data.user.email});
  assert.equal((await f.api('acceptInvitation',{invitationCode:invite.data.invitationCode},f.native(other))).status,403);
  assert.equal((await f.api('acceptInvitation',{invitationCode:invite.data.invitationCode},f.native(intended))).status,200);
  const timestamp=f.accounts.now();for(let i=0;i<900;i++)f.store.db.prepare('INSERT INTO auth_mail_attempts(id,created) VALUES(?,?)').run('fixture-'+i,timestamp-600000);
  const blocked=await f.call('/auth/email/start',{email:'budget@example.test',client:'native'});assert.equal(blocked.status,429);assert.equal(blocked.data.code,'MAIL_BUDGET_LIMIT');
  f.advance(31*86400000+1000);assert.equal((await f.call('/auth/email/start',{email:'budget@example.test',client:'native'})).status,200);
 }finally{await f.close();}
});

test('Yandex browser state/cookie and native handoff PKCE are one-use; equal email does not merge identities',async()=>{
 let exchangeCount=0;
 const f=await fixture({authOptions:{sendEmail:async()=>{},yandex:{authorize:({state,codeChallenge})=>'https://oauth.yandex.ru/authorize?'+new URLSearchParams({state,code_challenge:codeChallenge}),exchange:async()=>{exchangeCount++;return {id:'yandex-subject',email:'same@example.test',nickname:'Яндекс'};}}}});
 try{
  const verifier='a'.repeat(43),challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
  const start=await f.call('/auth/yandex/start?client=native&codeChallenge='+challenge);assert.equal(start.status,302);
  const state=new URL(start.headers.get('location')).searchParams.get('state'),Cookie=start.headers.get('set-cookie').split(';')[0];
  assert.equal((await f.call('/auth/yandex/callback?state='+state+'&code=test')).status,401);
  const callback=await f.call('/auth/yandex/callback?state='+state+'&code=test',undefined,{Cookie});assert.equal(callback.status,302);assert.equal(exchangeCount,1);
  const location=new URL(callback.headers.get('location'));assert.equal(location.origin,'https://sadzvuka.ru');assert.equal(location.pathname,'/auth/app');const code=location.searchParams.get('code');assert.ok(code);assert.ok(!location.searchParams.has('token'));
  assert.equal((await f.call('/auth/native/exchange',{code,codeVerifier:'b'.repeat(43)})).status,401);
  const exchange=await f.call('/auth/native/exchange',{code,codeVerifier:verifier});assert.equal(exchange.status,200);assert.ok(exchange.data.sessionToken);
  assert.equal((await f.call('/auth/native/exchange',{code,codeVerifier:verifier})).status,401);
  assert.equal((await f.call('/auth/yandex/callback?state='+state+'&code=test',undefined,{Cookie})).status,401);
  const emailAccount=f.store.transaction(()=>f.accounts.identity('email','same@example.test','same@example.test','Email'));assert.notEqual(emailAccount.id,exchange.data.user.id);
 }finally{await f.close();}
});

test('quota windows and concurrency are shared by principal, durable across restart, HEAD/flags do not reset bytes',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'songs-quota-')),s=new Store(directory);let clock=1700000000000;
 try{
  const q=new Quotas(s.db,{now:()=>clock,apiSecond:2,apiMinute:3,studentHour:10,studentDay:15,teacherHour:20,teacherDay:30});
  q.request('account:a');q.request('account:a');assert.throws(()=>q.request('account:a'),e=>e.status===429&&e.code==='API_SECOND');
  clock+=2001;q.request('account:a');assert.throws(()=>q.request('account:a'),e=>e.code==='API_MINUTE');
  clock+=61000;q.request('account:a');q.add('account:a','bytes',8);assert.throws(()=>q.checkBytes('account:a',false,3),e=>e.code==='TRANSFER_QUOTA');
  const second=new Quotas(s.db,{now:()=>clock,studentHour:10});assert.throws(()=>second.checkBytes('account:a',false,3));
  const release=[];for(let i=0;i<6;i++)release.push(q.open('account:b',false,i<2));assert.throws(()=>q.open('account:b',false));release.forEach(f=>f());
  const d1=q.open('account:b',false,true),d2=q.open('account:b',false,true);assert.throws(()=>q.open('account:b',false,true));d1();d2();
  const heavy=q.acquireHeavy();assert.throws(()=>q.acquireHeavy());heavy();q.acquireHeavy()();
  clock+=3601000;q.checkBytes('account:a',false,7);q.add('account:a','bytes',7);assert.throws(()=>q.checkBytes('account:a',false,1));
  clock+=86401000;q.checkBytes('account:a',false,10);
 }finally{s.close();fs.rmSync(directory,{recursive:true,force:true});}
});

test('account API rate is stable across multiple native sessions and produces JSON429 Retry-After',async()=>{
 const f=await fixture({rateLimits:{apiSecond:100,apiMinute:180}});try{
  const u=await f.login();f.advance(60001);const other=await f.login();assert.equal(other.data.user.id,u.data.user.id);
  f.quotas.options.apiSecond=2;
  assert.equal((await f.api('library',{},f.native(u))).status,200);assert.equal((await f.api('library',{},f.native(other))).status,200);
  const denied=await f.api('library',{},f.native(u));assert.equal(denied.status,429);assert.ok(Number(denied.headers.get('retry-after'))>=1);assert.equal(denied.data.code,'API_SECOND');
  f.advance(2001);assert.equal((await f.api('library',{},f.native(u))).status,200);
 }finally{await f.close();}
});

test('Range bytes are charged across tickets/flags/legacy and HEAD is free, quota returns429 without logout',async()=>{
 const f=await fixture({rateLimits:{apiSecond:100,studentHour:12,studentDay:30}});try{
  const u=await f.login(),h=f.native(u),principal='account:'+u.data.user.id;
  await f.api('bindAccountSpaces',{key:'teacher',accountId:u.data.user.id,folderIds:['a']});
  const one=(await f.api('url',{folder:'a',name:'song.mp3'},h)).data.href;
  assert.equal((await fetch(f.media(one),{method:'HEAD'})).status,200);assert.equal(f.quotas.sum(principal,'bytes',3600000),0);
  const first=await fetch(f.media(one),{headers:{Range:'bytes=0-3'}});assert.equal(first.status,206);await first.arrayBuffer();assert.equal(f.quotas.sum(principal,'bytes',3600000),4);
  const legacy=(await f.api('url',{key:'key-a',folder:'a',name:'song.mp3',download:true})).data.href;
  const second=await fetch(f.media(legacy)+'&download=0',{headers:{Range:'bytes=0-3'}});await second.arrayBuffer();assert.equal(f.quotas.sum(principal,'bytes',3600000),8);
  const denied=await fetch(f.media(one));assert.equal(denied.status,429);assert.equal((await denied.json()).code,'TRANSFER_QUOTA');assert.ok(denied.headers.has('retry-after'));
  assert.equal((await f.api('library',{},h)).status,200);
 }finally{await f.close();}
});

test('cancelled throttled transfer charges sent chunks and releases all active slots',async()=>{
 const f=await fixture({rateLimits:{apiSecond:100,transferRate:65536}});try{
  f.store.saveFile('a','big.mp3',f.store.putBytes(Buffer.alloc(262144,7)));
  const u=await f.login(),h=f.native(u),principal='account:'+u.data.user.id;
  await f.api('bindAccountSpaces',{key:'teacher',accountId:u.data.user.id,folderIds:['a']});
  const ticket=(await f.api('url',{folder:'a',name:'big.mp3'},h)).data.href;
  const response=await fetch(f.media(ticket)),reader=response.body.getReader();const first=await reader.read();assert.ok(first.value.length>0);await reader.cancel();
  await new Promise(r=>setTimeout(r,60));const charged=f.quotas.sum(principal,'bytes',3600000);assert.ok(charged>=first.value.length&&charged<=131072);assert.equal(f.quotas.active.size,0);assert.equal(f.quotas.globalMedia,0);
 }finally{await f.close();}
});


test('effective group participants include direct accounts and inherited members without changing grants',async()=>{
 const f=await fixture();try{
  const direct=f.accounts.identity('yandex','direct','direct@example.test','Артём В.');
  const inherited=f.accounts.identity('yandex','inherited','inherited@example.test','Другой ученик');
  const stranger=f.accounts.identity('yandex','stranger','stranger@example.test','Чужой');
  f.store.transaction(()=>{f.accounts.bind(direct.id,['b','g']);f.accounts.bind(inherited.id,['a']);f.accounts.bind(stranger.id,[]);});
  const before=f.store.db.prepare('SELECT * FROM account_space_bindings ORDER BY account,folder').all();
  const library=await f.api('library',{key:'teacher'});
  const people=library.data.students.find(s=>s.id==='g').accountParticipants;
  assert.deepEqual(new Set(people.map(a=>a.id)),new Set([direct.id,inherited.id]));
  assert.equal(people.find(a=>a.id===direct.id).direct,true);
  assert.deepEqual(people.find(a=>a.id===inherited.id).viaFolderIds,['a']);
  assert.deepEqual(f.store.db.prepare('SELECT * FROM account_space_bindings ORDER BY account,folder').all(),before);
  const u=await f.login();f.accounts.bind(u.data.user.id,['g']);
  assert.equal((await f.api('library',{},f.native(u))).data.students[0].accountParticipants,undefined,'student must not receive other account details');
 }finally{await f.close();}
});

test('legacy session migration adds descriptions without resetting sessions and exposes them only to their owner',async()=>{
 const f=await fixture();try{
  const u=await f.login(),headers={...f.native(u),'User-Agent':'Dart/3.5 (dart:io)'};
  const result=await f.call('/auth/sessions',undefined,headers);
  assert.equal(result.status,200);assert.equal(result.data.sessions.length,1);
  assert.equal(result.data.sessions[0].user_agent,headers['User-Agent']);
  assert.equal(result.data.sessions[0].current,true);
  const other=await f.login('other@example.test');
  assert(!((await f.call('/auth/sessions',undefined,f.native(other))).data.sessions.some(s=>s.id===result.data.sessions[0].id)));
  assert.equal((await f.api('library',{},headers)).status,200);
 }finally{await f.close();}
});


