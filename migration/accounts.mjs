import crypto from 'node:crypto';
import {HttpError, digest} from './local-store.mjs';

const random=()=>crypto.randomBytes(32).toString('base64url');
const cookieName='__Host-session';
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&crypto.timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));
const publicUser=a=>({id:a.id,email:a.email,nickname:a.nickname,role:a.role});
const pkce=v=>crypto.createHash('sha256').update(v).digest('base64url');
const invalid=()=>new HttpError(401,'Вход не подтверждён или срок действия истёк','AUTH_EXPIRED');
const unavailable=()=>new HttpError(503,'Этот способ входа пока не настроен','AUTH_PROVIDER_UNAVAILABLE');
function emailAddress(value){
 if(typeof value!=='string')throw new HttpError(400,'Проверьте адрес почты');
 const address=value.trim().toLowerCase();if(address.length>254||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))throw new HttpError(400,'Проверьте адрес почты');
 return address;
}
function nickname(value){if(value===undefined)return '';if(typeof value!=='string'||value.trim().length>80||/[\u0000-\u001f]/.test(value))throw new HttpError(400,'Проверьте имя');return value.trim();}
export class Accounts {
 constructor(store,{sendEmail,yandex,now=Date.now,sessionMs=30*86400000,legacyAllowed=true,requireTeacherMfa=false}={}){
  this.store=store;this.db=store.db;this.sendEmail=sendEmail;this.yandex=yandex;this.now=now;this.sessionMs=sessionMs;this.legacyDefault=legacyAllowed;this.requireTeacherMfa=requireTeacherMfa===true;
  this.db.exec(`
   CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,email TEXT,nickname TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'student' CHECK(role IN ('teacher','student')),disabled INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS account_identities(provider TEXT NOT NULL,subject TEXT NOT NULL,account TEXT NOT NULL REFERENCES accounts(id),PRIMARY KEY(provider,subject));
   CREATE TABLE IF NOT EXISTS account_space_bindings(account TEXT NOT NULL REFERENCES accounts(id),folder TEXT NOT NULL REFERENCES folders(id),PRIMARY KEY(account,folder));
   CREATE TABLE IF NOT EXISTS legacy_account_links(folder TEXT PRIMARY KEY REFERENCES folders(id),account TEXT NOT NULL REFERENCES accounts(id));
   CREATE TABLE IF NOT EXISTS account_sessions(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,account TEXT NOT NULL REFERENCES accounts(id),csrf TEXT NOT NULL,client TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS account_challenges(id TEXT PRIMARY KEY,kind TEXT NOT NULL,subject TEXT NOT NULL,proof TEXT NOT NULL,client TEXT NOT NULL,nickname TEXT NOT NULL DEFAULT '',expires INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,used INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS account_invitations(hash TEXT PRIMARY KEY,folders TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0,created_by TEXT NOT NULL,target_email TEXT,target_account TEXT);
   CREATE INDEX IF NOT EXISTS sessions_account ON account_sessions(account);
   CREATE INDEX IF NOT EXISTS challenges_subject ON account_challenges(kind,subject,created);
   CREATE TABLE IF NOT EXISTS auth_mail_attempts(id TEXT PRIMARY KEY,created INTEGER NOT NULL);
  `);
  if(!this.db.prepare('PRAGMA table_info(accounts)').all().some(c=>c.name==='access_version'))this.db.exec('ALTER TABLE accounts ADD COLUMN access_version INTEGER NOT NULL DEFAULT 0');
  if(!this.db.prepare('PRAGMA table_info(account_sessions)').all().some(c=>c.name==='mfa_verified'))this.db.exec('ALTER TABLE account_sessions ADD COLUMN mfa_verified INTEGER NOT NULL DEFAULT 0');
  if(!this.db.prepare('PRAGMA table_info(account_sessions)').all().some(c=>c.name==='user_agent'))this.db.exec("ALTER TABLE account_sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT ''");
  const invitationColumns=this.db.prepare('PRAGMA table_info(account_invitations)').all();
  for(const name of ['target_email','target_account'])if(!invitationColumns.some(c=>c.name===name))this.db.exec(`ALTER TABLE account_invitations ADD COLUMN ${name} TEXT`);
 }
 get legacyAllowed(){return this.legacyDefault&&!this.db.prepare("SELECT 1 FROM settings WHERE name='legacy-auth-disabled' AND value='true'").get();}
 capabilities(){return {email:typeof this.sendEmail==='function',yandex:!!this.yandex};}
 mfaState(account,verified=false){return {mfaEnabled:this.requireTeacherMfa&&account.role==='teacher'&&!!this.mfa?.enabled(account),mfaRequired:this.requireTeacherMfa&&account.role==='teacher'&&!verified};}
 assertMfa(auth){if(this.requireTeacherMfa&&auth.account.role==='teacher'&&!auth.session.mfa_verified)throw new HttpError(403,'Подтвердите вход кодом из приложения-аутентификатора','MFA_REQUIRED');}
 cleanExpired(){const now=this.now();this.db.prepare('DELETE FROM account_challenges WHERE expires<?').run(now-86400000);this.db.prepare('DELETE FROM account_sessions WHERE expires<? OR (revoked=1 AND created<?)').run(now-86400000,now-90*86400000);}
 account(id){const a=this.db.prepare('SELECT * FROM accounts WHERE id=? AND disabled=0').get(id);if(!a)throw invalid();return a;}
 identity(provider,subject,email,nick){
  const row=this.db.prepare('SELECT account FROM account_identities WHERE provider=? AND subject=?').get(provider,subject);
  if(row)return this.account(row.account);
  const id=crypto.randomUUID();this.db.prepare('INSERT INTO accounts(id,email,nickname,created) VALUES(?,?,?,?)').run(id,email||null,nick||email?.split('@')[0]||'Ученик',this.now());
  this.db.prepare('INSERT INTO account_identities(provider,subject,account) VALUES(?,?,?)').run(provider,subject,id);
  return this.account(id);
 }
 issue(account,client,res,{mfaVerified=false}={}){
  if(!['web','native'].includes(client))throw new HttpError(400,'Неизвестное устройство');
  const token=random(),id=crypto.randomUUID(),csrf=random(),now=this.now();
  // A bounded list of revocable device sessions; old sessions are not silently recycled.
  const count=this.db.prepare('SELECT count(*) AS n FROM account_sessions WHERE account=? AND revoked=0 AND expires>?').get(account.id,now).n;
  if(count>=30)throw new HttpError(429,'Слишком много устройств. Завершите прежний вход.','SESSION_LIMIT');
  this.db.prepare('INSERT INTO account_sessions(id,token_hash,account,csrf,client,created,expires,mfa_verified) VALUES(?,?,?,?,?,?,?,?)').run(id,digest(token),account.id,csrf,client,now,now+this.sessionMs,mfaVerified?1:0);
  if(client==='web')res.setHeader('Set-Cookie',`${cookieName}=${token}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(this.sessionMs/1000)}`);
  return {authenticated:true,user:publicUser(account),csrfToken:csrf,...(client==='native'?{sessionToken:token}:{}),capabilities:this.capabilities(),legacyAllowed:this.legacyAllowed,...this.mfaState(account,mfaVerified)};
 }
 session(req,{optional=false}={}){
  const authorization=req.headers.authorization;
  let token,via;
  if(authorization){const match=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization);if(!match)throw invalid();token=match[1];via='native';}
  else {
   const matches=(req.headers.cookie||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(cookieName+'='));
   if(matches.length>1)throw invalid();
   if(matches.length){token=matches[0].slice(cookieName.length+1);via='web';}
  }
  if(!token){if(optional)return null;throw invalid();}
  if(!/^[A-Za-z0-9_-]{43}$/.test(token)){if(optional&&via==='web')return null;throw invalid();}
  const s=this.db.prepare('SELECT * FROM account_sessions WHERE token_hash=? AND revoked=0 AND expires>?').get(digest(token),this.now());
  if(!s||s.client!==via){if(optional&&via==='web')return null;throw invalid();}
  try{
   const account=this.account(s.account),agent=String(req.headers['user-agent']||'').slice(0,512);
   // Old sessions acquire a descriptive label on their next ordinary request.
   // Never infer permissions, identity, or authentication from this label.
   if(!s.user_agent&&agent){this.db.prepare("UPDATE account_sessions SET user_agent=? WHERE id=? AND user_agent=''").run(agent,s.id);s.user_agent=agent;}
   return {account,session:s,via};
  }catch(error){if(optional&&via==='web')return null;throw error;}
 }
 csrf(req,auth,origins){
  if(auth.via!=='web')return;
  if(!origins.has(req.headers.origin)||!eq(req.headers['x-csrf-token'],auth.session.csrf))throw new HttpError(403,'Обновите страницу и повторите действие','CSRF_INVALID');
 }
 sessionById(id){const s=this.db.prepare('SELECT * FROM account_sessions WHERE id=? AND revoked=0 AND expires>?').get(id,this.now());if(!s)throw invalid();return {session:s,account:this.account(s.account)};}
 folders(account){
  const direct=this.db.prepare('SELECT folder FROM account_space_bindings WHERE account=?').all(account.id).map(r=>r.folder);
  return this.store.folders().filter(f=>direct.includes(f.id)||direct.some(id=>this.store.canReadSpace(id,f.id)));
 }
 canRead(account,folder){return account.role==='teacher'||this.folders(account).some(f=>f.id===folder);}
 participants(folder){
  return this.db.prepare("SELECT id,email,nickname,role FROM accounts WHERE disabled=0 AND role='student'").all().flatMap(account=>{
   const bindings=this.db.prepare('SELECT folder FROM account_space_bindings WHERE account=?').all(account.id).map(row=>row.folder);
   const viaFolderIds=bindings.filter(id=>id!==folder&&this.store.canReadSpace(id,folder));
   const direct=bindings.includes(folder);
   return direct||viaFolderIds.length?[{id:account.id,nickname:account.nickname,email:account.email,direct,viaFolderIds}]:[];
  });
 }
 bind(accountId,ids){
  const account=this.account(accountId);
  if(!Array.isArray(ids)||ids.length>200||new Set(ids).size!==ids.length||ids.some(x=>typeof x!=='string'))throw new HttpError(400,'Проверьте пространства');
  if(account.role==='teacher'&&ids.length)throw new HttpError(400,'Преподавателю не нужна личная привязка');
  for(const id of ids){
   const f=this.store.folder(id);if(f.kind!=='individual')continue;
   const owner=this.db.prepare('SELECT account FROM legacy_account_links WHERE folder=?').get(id);
   if(owner&&owner.account!==accountId)throw new HttpError(409,'Это личное пространство уже связано с другим аккаунтом','INDIVIDUAL_ALREADY_LINKED');
  }
  const before=this.db.prepare('SELECT folder FROM account_space_bindings WHERE account=?').all(accountId).map(r=>r.folder);
  for(const id of ids)if(this.store.folder(id).kind==='individual')this.db.prepare('INSERT OR IGNORE INTO legacy_account_links(folder,account) VALUES(?,?)').run(id,accountId);
  this.db.prepare('DELETE FROM account_space_bindings WHERE account=?').run(accountId);
  this.db.prepare('UPDATE accounts SET access_version=access_version+1 WHERE id=?').run(accountId);
  for(const id of ids)this.db.prepare('INSERT INTO account_space_bindings(account,folder) VALUES(?,?)').run(accountId,id);
  for(const id of new Set([...before,...ids]))this.db.prepare('UPDATE folders SET access_version=access_version+1 WHERE id IN (SELECT folder FROM legacy_account_links WHERE account=? AND folder=?)').run(accountId,id);
  // Keep legacy reading preference on the first verified individual binding.
  if(!this.db.prepare('SELECT 1 FROM user_preferences WHERE principal=?').get('account:'+accountId)){
   const individual=ids.map(id=>this.store.folder(id)).find(f=>f.kind==='individual');
   if(individual){const old=this.db.prepare('SELECT reading_font FROM user_preferences WHERE principal=?').get(digest(individual.key));if(old)this.store.savePreferences('account:'+accountId,old.reading_font);}
  }
  this.store.audit('account-bind',{account:accountId,folders:ids});
 }
 revokeInheritedForArchivedMember(member){
  const linked=this.db.prepare('SELECT account FROM account_space_bindings WHERE folder=?').all(member);
  const groups=this.db.prepare('SELECT space FROM space_memberships WHERE member=?').all(member);
  for(const {account} of linked)for(const {space} of groups){
   const retained=this.db.prepare("SELECT 1 FROM account_space_bindings b JOIN folders f ON f.id=b.folder JOIN space_memberships m ON m.member=f.id WHERE b.account=? AND m.space=? AND f.deleted=0 AND f.archived_at IS NULL AND f.kind='individual'").get(account,space);
   if(!retained)this.db.prepare('DELETE FROM account_space_bindings WHERE account=? AND folder=?').run(account,space);
  }
 }
 async route(req,res,url,body,origins){
  const p=url.pathname,method=req.method;
  if(p==='/auth/session'&&method==='GET'){
   const a=this.session(req,{optional:true});
   if(!a&&(req.headers.cookie||'').includes(cookieName+'='))res.setHeader('Set-Cookie',`${cookieName}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
   return a?{authenticated:true,user:publicUser(a.account),csrfToken:a.session.csrf,capabilities:this.capabilities(),legacyAllowed:this.legacyAllowed,...this.mfaState(a.account,a.session.mfa_verified)}:{authenticated:false,user:null,csrfToken:null,capabilities:this.capabilities(),legacyAllowed:this.legacyAllowed,mfaEnabled:false,mfaRequired:false};
  }
  if(p.startsWith('/auth/mfa/')&&method==='POST'){
   if(!this.requireTeacherMfa)throw new HttpError(404,'Дополнительный Authenticator не используется');
   const a=this.session(req);this.csrf(req,a,origins);
   if(a.account.role!=='teacher'||!this.mfa)throw new HttpError(403,'Настройка доступна преподавателю');
   if(p==='/auth/mfa/setup'){
    try{return this.mfa.startEnrollment(a.account);}catch(error){throw new HttpError(error.status===409?409:400,'Не удалось начать настройку дополнительной защиты','MFA_SETUP_FAILED');}
   }
   const recent=this.db.prepare("SELECT count(*) AS n FROM account_challenges WHERE kind='mfa-attempt' AND subject=? AND created>?").get(a.account.id,this.now()-300000).n;
   if(recent>=5){const e=new HttpError(429,'Подождите перед новой попыткой','MFA_RETRY');e.retryAfter=300;throw e;}
   this.db.prepare('INSERT INTO account_challenges(id,kind,subject,proof,client,expires,created) VALUES(?,?,?,?,?,?,?)').run(random(),'mfa-attempt',a.account.id,'',a.via,this.now()+300000,this.now());
   if(typeof body.code!=='string'||body.code.length>100)throw new HttpError(400,'Проверьте код');
   let recoveryCodes,verified=true;
   if(p==='/auth/mfa/confirm'){
    try{recoveryCodes=this.mfa.confirmEnrollment(a.account,body.code);}catch{throw new HttpError(403,'Код не подошёл','MFA_INVALID');}
   }else if(p==='/auth/mfa/verify'){
    let valid=false;try{valid=this.mfa.verify(a.account,body.code);}catch{}if(!valid)throw new HttpError(403,'Код не подошёл','MFA_INVALID');
   }else if(p==='/auth/mfa/disable'){
    let valid=false;try{valid=this.mfa.disable(a.account,body.code);}catch{}if(!valid)throw new HttpError(403,'Код не подошёл','MFA_INVALID');verified=false;
   }else throw new HttpError(404,'Не найдено');
   return this.store.transaction(()=>{
    this.db.prepare('UPDATE account_sessions SET revoked=1 WHERE '+(p==='/auth/mfa/disable'?'account=?':'id=?')).run(p==='/auth/mfa/disable'?a.account.id:a.session.id);
    return {...this.issue(a.account,a.via,res,{mfaVerified:verified}),...(recoveryCodes?{recoveryCodes}:{})};
   });
  }
  if(p==='/auth/email/start'&&method==='POST'){
   if(!this.sendEmail)throw unavailable();
   const email=emailAddress(body.email),nick=nickname(body.nickname),client=body.client||'web';
   if(!['web','native'].includes(client))throw new HttpError(400,'Неизвестное устройство');
   const now=this.now();this.cleanExpired();
   if(this.db.prepare("SELECT count(*) AS n FROM account_challenges WHERE kind='email' AND created>?").get(now-300000).n>=20)throw new HttpError(429,'Почта временно занята. Попробуйте через несколько минут.','EMAIL_PROVIDER_LIMIT');
   this.db.prepare('DELETE FROM auth_mail_attempts WHERE created<?').run(now-62*86400000);
   if(this.db.prepare('SELECT count(*) AS n FROM auth_mail_attempts WHERE created>?').get(now-31*86400000).n>=900){const e=new HttpError(429,'Лимит писем исчерпан. Используйте другой способ входа.','MAIL_BUDGET_LIMIT');e.retryAfter=86400;throw e;}
   const recent=this.db.prepare("SELECT created FROM account_challenges WHERE kind='email' AND subject=? ORDER BY created DESC LIMIT 1").get(email);
   if(recent&&recent.created+60000>now){const e=new HttpError(429,'Подождите перед новым письмом','EMAIL_RETRY');e.retryAfter=Math.ceil((recent.created+60000-now)/1000);throw e;}
   if(this.db.prepare("SELECT count(*) AS n FROM account_challenges WHERE kind='email' AND subject=? AND created>?").get(email,now-3600000).n>=5)throw new HttpError(429,'Слишком много запросов письма','EMAIL_LIMIT');
   const id=random(),code=String(crypto.randomInt(100000,1000000));
   this.db.prepare('INSERT INTO account_challenges(id,kind,subject,proof,client,nickname,expires,created) VALUES(?,?,?,?,?,?,?,?)').run(id,'email',email,digest(id+':'+code),client,nick,now+600000,now);
   this.db.prepare('INSERT INTO auth_mail_attempts(id,created) VALUES(?,?)').run(id,now);
   try{await this.sendEmail({email,code,expiresIn:600});}catch{this.db.prepare('UPDATE account_challenges SET used=1 WHERE id=?').run(id);throw unavailable();}
   return {challengeId:id,retryAfter:60};
  }
  if(p==='/auth/email/verify'&&method==='POST'){
   const c=this.db.prepare("SELECT * FROM account_challenges WHERE id=? AND kind='email'").get(typeof body.challengeId==='string'?body.challengeId:'');
   if(!c||c.used||c.expires<=this.now()||c.attempts>=5||c.client!==(body.client||'web'))throw invalid();
   this.db.prepare('UPDATE account_challenges SET attempts=attempts+1 WHERE id=?').run(c.id);
   if(!eq(c.proof,digest(c.id+':'+String(body.code))))throw invalid();
   return this.store.transaction(()=>{
    this.db.prepare('UPDATE account_challenges SET used=1 WHERE id=?').run(c.id);
    return this.issue(this.identity('email',c.subject,c.subject,c.nickname),c.client,res);
   });
  }
  if(p==='/auth/yandex/start'&&method==='GET'){
   if(!this.yandex)throw unavailable();
   this.cleanExpired();
   const client=url.searchParams.get('client')||'web',challenge=url.searchParams.get('codeChallenge')||'';
   if(!['web','native'].includes(client)||(client==='native'&&!/^[A-Za-z0-9_-]{43}$/.test(challenge)))throw new HttpError(400,'Требуется PKCE');
   const state=random(),verifier=random(),binding=random();
   this.db.prepare('INSERT INTO account_challenges(id,kind,subject,proof,client,nickname,expires,created) VALUES(?,?,?,?,?,?,?,?)').run(state,'yandex',verifier,digest(binding),client,challenge,this.now()+600000,this.now());
   res.setHeader('Set-Cookie',`__Host-oauth=${binding}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`);
   const target=await this.yandex.authorize({state,codeChallenge:pkce(verifier)});
   res.writeHead(302,{Location:target}).end();return null;
  }
  if(p==='/auth/yandex/callback'&&method==='GET'){
   if(!this.yandex)throw unavailable();
   const state=url.searchParams.get('state'),code=url.searchParams.get('code');
   const c=this.db.prepare("SELECT * FROM account_challenges WHERE id=? AND kind='yandex'").get(state||'');
   const binding=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('__Host-oauth='))?.slice(13);
   if(!c||c.used||c.expires<=this.now()||!code||!eq(c.proof,digest(binding||'')))throw invalid();
   this.db.prepare('UPDATE account_challenges SET used=1 WHERE id=?').run(c.id);
   let identity;try{identity=await this.yandex.exchange({code,codeVerifier:c.subject});}catch{throw invalid();}
   if(!identity||typeof identity.id!=='string'||!identity.id||identity.id.length>200)throw invalid();
   const account=this.store.transaction(()=>this.identity('yandex',identity.id,identity.email?emailAddress(identity.email):null,nickname(identity.nickname||'')));
   if(c.client==='native'){
    const handoff=random();this.db.prepare('INSERT INTO account_challenges(id,kind,subject,proof,client,expires,created) VALUES(?,?,?,?,?,?,?)').run(digest(handoff),'handoff',account.id,c.nickname,'native',this.now()+60000,this.now());
    res.writeHead(302,{Location:'https://sadzvuka.ru/auth/app?code='+encodeURIComponent(handoff),'Set-Cookie':'__Host-oauth=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'}).end();return null;
   }
   this.issue(account,'web',res);res.writeHead(302,{Location:'/#/'}).end();return null;
  }
  if(p==='/auth/native/exchange'&&method==='POST'){
   if(typeof body.code!=='string'||typeof body.codeVerifier!=='string'||!/^[A-Za-z0-9._~-]{43,128}$/.test(body.codeVerifier))throw invalid();
   const c=this.db.prepare("SELECT * FROM account_challenges WHERE id=? AND kind='handoff'").get(digest(body.code));
   if(!c||c.used||c.expires<=this.now()||!eq(c.proof,pkce(body.codeVerifier)))throw invalid();
   return this.store.transaction(()=>{this.db.prepare('UPDATE account_challenges SET used=1 WHERE id=?').run(c.id);return this.issue(this.account(c.subject),'native',res);});
  }
  if(['/auth/logout','/auth/sessions','/auth/sessions/revoke'].includes(p)){
   if(p==='/auth/logout'&&method==='POST'&&!req.headers.authorization&&!this.session(req,{optional:true})){res.setHeader('Set-Cookie',`${cookieName}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);return {ok:true};}
   const a=this.session(req);if(method==='POST')this.csrf(req,a,origins);
   if(p==='/auth/sessions'&&method==='GET')return {sessions:this.db.prepare('SELECT id,client,created,expires,user_agent FROM account_sessions WHERE account=? AND revoked=0 AND expires>? ORDER BY created DESC').all(a.account.id,this.now()).map(s=>({...s,current:s.id===a.session.id}))};
   if(p==='/auth/logout'&&method==='POST'){
    this.db.prepare('UPDATE account_sessions SET revoked=1 WHERE id=?').run(a.session.id);res.setHeader('Set-Cookie',`${cookieName}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);return {ok:true};
   }
   if(p==='/auth/sessions/revoke'&&method==='POST'){
    if(typeof body.sessionId!=='string')throw new HttpError(400,'Выберите устройство');
    this.db.prepare('UPDATE account_sessions SET revoked=1 WHERE id=? AND account=?').run(body.sessionId,a.account.id);return {ok:true};
   }
  }
  throw new HttpError(404,'Не найдено');
 }
}

export function configuredYandex(env=process.env){
 if(!env.YANDEX_CLIENT_ID||!env.YANDEX_REDIRECT_URI)return undefined;
 const redirect=new URL(env.YANDEX_REDIRECT_URI);if(redirect.protocol!=='https:'||redirect.pathname!=='/auth/yandex/callback')throw new Error('Invalid Yandex callback');
 return {
  authorize({state,codeChallenge}){const u=new URL('https://oauth.yandex.ru/authorize');u.search=new URLSearchParams({response_type:'code',client_id:env.YANDEX_CLIENT_ID,redirect_uri:redirect.href,state,code_challenge:codeChallenge,code_challenge_method:'S256',scope:'login:info login:email'});return u.href;},
  async exchange({code,codeVerifier}){
   const res=await fetch('https://oauth.yandex.ru/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:env.YANDEX_CLIENT_ID,code,code_verifier:codeVerifier,...(env.YANDEX_CLIENT_SECRET?{client_secret:env.YANDEX_CLIENT_SECRET}:{})}),signal:AbortSignal.timeout(10000)});
   if(!res.ok)throw invalid();const token=await res.json();if(typeof token.access_token!=='string')throw invalid();
   const info=await fetch('https://login.yandex.ru/info?format=json',{headers:{Authorization:'OAuth '+token.access_token},signal:AbortSignal.timeout(10000)});if(!info.ok)throw invalid();
   const user=await info.json();return {id:user.id,email:user.default_email,nickname:user.display_name||user.login};
  }
 };
}
