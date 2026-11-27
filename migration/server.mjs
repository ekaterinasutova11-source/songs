import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Store, HttpError, META_NAME, cleanName, existingName, cleanPatch, digest, newKey } from './local-store.mjs';
import { pathToFileURL } from 'node:url';
import { saveLyrics, saveTimings, renameSong } from './song-editing.mjs';
import { AudioProcessor, renderSettings } from './audio-processing.mjs';
import { inheritTrackMetadata, renameTrackMetadata, removeTrackMetadata, timingForTrack } from './track-metadata.mjs';
import { AUDIO_EXT, parseFileName, buildFileName, variantName, songKey as normalizedSongKey } from '../parse.js';
import {Accounts, configuredYandex} from './accounts.mjs';
import {Quotas} from './quotas.mjs';
import {configuredEmail} from './email-provider.mjs';
import {AccountMfa} from './account-mfa.mjs';

const safeEqual = (a, b) => typeof a === 'string' && typeof b === 'string' && crypto.timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));
const dictionary = value => Object.assign(Object.create(null), value || {});
const songKey = value => {
  const key = String(value || '');
  if (!key || key.length > 500 || ['__proto__','constructor','prototype'].includes(key)) throw new HttpError(400, 'Некорректный ключ песни');
  return key;
};
export function checkedUploadSize(current,chunkLength,limit=1073741824){
  if(!Number.isSafeInteger(current)||current<0||!Number.isSafeInteger(chunkLength)||chunkLength<0||!Number.isSafeInteger(limit)||limit<0||limit>1073741824||current+chunkLength>limit)throw new HttpError(413,'Файл слишком большой');
  return current+chunkLength;
}
export function createApp({ directory, teacherKey, signingKey, baseUrl, readOnly = true, origins = [], maxUpload = 1073741824, audioOptions = {}, uploadLimits = {}, authOptions = {}, rateLimits = {}, now=Date.now }) {
  if (!teacherKey || !signingKey || !/^https?:\/\//.test(baseUrl)) throw new Error('Missing application configuration');
  const store = new Store(directory);
  if(!Number.isSafeInteger(maxUpload)||maxUpload<=0||maxUpload>1073741824)throw new Error('Invalid upload maximum');
  const accounts=new Accounts(store,{now,...authOptions});
  accounts.mfa=new AccountMfa(store.db,{now,encryptionKey:authOptions.mfaEncryptionKey??crypto.createHmac('sha256',signingKey).update('accounts-totp-encryption-v1').digest()});
  const quotas=new Quotas(store.db,{now,...(rateLimits===false?{enabled:false}:rateLimits)});
  const processor = new AudioProcessor(directory,audioOptions);
  const allowed = new Set([new URL(baseUrl).origin, ...origins]);
  const uploadRequestTimeout=1800000;
  const limits = {windowMs:3600000,activeLeaseMs:uploadRequestTimeout+30000,globalConcurrent:4,principalConcurrent:2,globalRequests:240,principalRequests:60,globalBytes:8589934592,principalBytes:2147483648,...uploadLimits};
  for (const limit of Object.values(limits)) if (!Number.isSafeInteger(limit) || limit<=0) throw new Error('Invalid upload limits');
  const pupilTextOnly = (teacher, name) => { if (!teacher && !/\.txt$/i.test(name)) throw new HttpError(403,'Аудио и PDF изменяет преподаватель'); };
  const assertWritable = () => { if (readOnly) throw new HttpError(503, 'Идёт проверка переноса. Изменения пока доступны только на рабочем сайте.'); };
  const personalAccessRequired = spaceId => {
    const error=new HttpError(403,'Откройте свою личную ссылку, чтобы войти в группу','PERSONAL_ACCESS_REQUIRED');
    if(spaceId)error.spaceId=spaceId;
    return error;
  };
  function authenticate(key,requestAuth) {
    if(!key&&requestAuth){
      const fresh=accounts.sessionById(requestAuth.session.id),account=fresh.account;
      accounts.assertMfa(fresh);
      const own=accounts.folders(account).find(f=>f.kind==='individual')||{id:null,access_version:0};
      return {teacher:account.role==='teacher',account,sessionId:fresh.session.id,own,principal:'account:'+account.id};
    }
    if(!accounts.legacyAllowed)throw new HttpError(401,'Войдите в аккаунт','ACCOUNT_REQUIRED');
    if (typeof key !== 'string' || !key) throw new HttpError(401, 'Нет ключа доступа');
    if (safeEqual(key, teacherKey)) {
      const owner=store.db.prepare("SELECT id FROM accounts WHERE role='teacher' AND disabled=0").all();
      return {teacher:true,principal:owner.length===1?'account:'+owner[0].id:digest(teacherKey)};
    }
    const own = store.folders({ includeArchived: true }).find(f => safeEqual(f.key, key));
    if (!own) throw new HttpError(403, 'Ссылка устарела или неверна — попросите новую у преподавателя');
    if(own.kind!=='individual')throw personalAccessRequired(own.id);
    if (own.archived_at) throw new HttpError(403, 'Преподаватель закрыл доступ к этой странице. Материалы сохранены; доступ можно восстановить.');
    const legacyLink=store.db.prepare('SELECT account FROM legacy_account_links WHERE folder=?').get(own.id);
    if(legacyLink){
      const account=accounts.account(legacyLink.account);
      if(!accounts.canRead(account,own.id))throw new HttpError(403,'Доступ к пространству отозван');
    }
    const bound=store.db.prepare('SELECT b.account FROM account_space_bindings b JOIN accounts a ON a.id=b.account WHERE b.folder=? AND a.disabled=0').all(own.id);
    return { teacher: false, own, principal:bound.length===1?'account:'+bound[0].account:digest(key) };
  }
  function folderFor(auth, id, write = false) {
    const folder = store.folder(id);
    if (!auth.teacher) {
      if (folder.archived_at || !(auth.account?accounts.canRead(auth.account,id):store.canReadSpace(auth.own.id, id))) throw new HttpError(403, 'Нет доступа к этой папке');
      if (write && ((auth.account?!accounts.folders(auth.account).some(f=>f.id===id&&f.kind==='individual'):auth.own.id!==id) || folder.kind !== 'individual')) throw new HttpError(403, 'Общие материалы изменяет преподаватель');
    }
    return folder;
  }
  const teacherOnly = auth => { if (!auth.teacher) throw new HttpError(403, 'Это может только преподаватель'); };
  function sign(payload) {
    const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${data}.${crypto.createHmac('sha256', signingKey).update(data).digest('base64url')}`;
  }
  function verify(token, purpose) {
    if (typeof token !== 'string' || token.length > 4096) throw new HttpError(403, 'Неверная ссылка');
    const [data, mac, extra] = token.split('.');
    const expected = crypto.createHmac('sha256', signingKey).update(data || '').digest('base64url');
    if (extra || !safeEqual(mac, expected)) throw new HttpError(403, 'Неверная ссылка');
    let payload;
    try { payload = JSON.parse(Buffer.from(data, 'base64url').toString()); } catch { throw new HttpError(403, 'Неверная ссылка'); }
    if (payload.purpose !== purpose || payload.expires < Date.now()) throw new HttpError(403, 'Ссылка истекла — откройте файл заново');
    if(!payload.accountId&&!accounts.legacyAllowed)throw new HttpError(401,'Войдите в аккаунт','ACCOUNT_REQUIRED');
    const folder = store.folder(payload.folder);
    if(payload.accountId){
      const current=accounts.sessionById(payload.sessionId);
      accounts.assertMfa(current);
      if(current.account.id!==payload.accountId||payload.principal!=='account:'+current.account.id||!accounts.canRead(current.account,folder.id)||(current.account.role!=='teacher'&&folder.archived_at))throw new HttpError(403,'Доступ отозван');
      if(!payload.teacher && (payload.accessVersion??0)!==folder.access_version)throw new HttpError(403,'Доступ отозван');
      if(payload.teacher!== (current.account.role==='teacher'))throw new HttpError(403,'Доступ изменился');
      if(payload.accountVersion!==current.account.access_version)throw new HttpError(403,'Доступ изменился');
      if(purpose==='upload'&&!payload.teacher&&folder.kind!=='individual')throw new HttpError(403,'Общие материалы изменяет преподаватель');
    } else if (!ticketTeacher(payload)) {
      const member = payload.memberId ? store.folder(payload.memberId) : folder;
      if(member.kind!=='individual')throw personalAccessRequired();
      if (folder.archived_at || member.archived_at || !safeEqual(payload.legacyPrincipal||payload.principal, digest(member.key)) ||
        (payload.accessVersion ?? 0) !== folder.access_version ||
        (payload.memberVersion ?? payload.accessVersion ?? 0) !== member.access_version ||
        !store.canReadSpace(member.id, folder.id) || (purpose === 'upload' && (member.id !== folder.id || folder.kind !== 'individual'))) throw new HttpError(403, 'Доступ отозван');
      const link=store.db.prepare('SELECT account FROM legacy_account_links WHERE folder=?').get(member.id);
      if(link){const a=accounts.account(link.account);if(!accounts.canRead(a,member.id)||!accounts.canRead(a,folder.id))throw new HttpError(403,'Доступ отозван');}
    }
    if (purpose === 'upload') {
      pupilTextOnly(ticketTeacher(payload),payload.name);
      if (payload.name===META_NAME || typeof payload.nonce!=='string' || !payload.nonce || !Number.isSafeInteger(payload.expires)) throw new HttpError(403,'Неверная ссылка');
      if(Object.hasOwn(payload,'uploadVersion')){
        const current=store.db.prepare('SELECT blob,modified FROM files WHERE folder=? AND name=? AND deleted=0').get(payload.folder,payload.name);
        if(payload.uploadVersion?(!current||current.blob!==payload.uploadVersion.blob||current.modified!==payload.uploadVersion.modified):!!current)throw new HttpError(409,'Файл изменился. Получите новую ссылку загрузки.','FILE_VERSION_CONFLICT');
      }
    }
    return payload;
  }
  const ticketTeacher=payload=>payload.accountId?payload.teacher:safeEqual(payload.legacyPrincipal||payload.principal,digest(teacherKey));
  const ticketBudget=payload=>{
    if(payload.accountId)return payload.principal;
    if(ticketTeacher(payload))return authenticate(teacherKey).principal;
    const member=store.folder(payload.memberId||payload.folder);return authenticate(member.key).principal;
  };
  const mediaPayload = (auth,folder,name,purpose='media') => ({purpose,folder:folder.id,name,principal:auth.principal,accessVersion:folder.access_version,
    ...(auth.account?{accountId:auth.account.id,accountVersion:auth.account.access_version,sessionId:auth.sessionId,teacher:auth.teacher}:{legacyPrincipal:auth.teacher?digest(teacherKey):digest(auth.own.key),...(!auth.teacher?{memberId:auth.own.id,memberVersion:auth.own.access_version}:{})}),expires:Date.now()+3600000});
  const namedDownload = (folder,name) => {
    const ext=path.extname(name), parsed=parseFileName(name);
    const title=AUDIO_EXT.test(name)?`${parsed.title} · ${variantName(parsed)}`:name.slice(0,-ext.length);
    return `${title} — ${folder.name} — Сад звука`.replace(/[\\/:*?"<>|\u0000-\u001f]/g,' ').slice(0,230-ext.length)+ext;
  };
  async function handle(body,requestAuth,req,res) {
    const auth = authenticate(body.key,requestAuth), action = body.action;
    if(action==='claimOwner'){
      assertWritable();if(!safeEqual(body.key,teacherKey)||!requestAuth)throw new HttpError(403,'Подтвердите вход преподавателя');
      return store.transaction(()=>{
        const previous=store.db.prepare("SELECT id FROM accounts WHERE role='teacher' AND disabled=0").get();
        if(previous&&previous.id!==requestAuth.account.id)throw new HttpError(409,'Аккаунт преподавателя уже назначен');
        store.db.prepare("UPDATE accounts SET role='teacher' WHERE id=?").run(requestAuth.account.id);
        store.db.prepare('UPDATE account_sessions SET revoked=1 WHERE account=?').run(requestAuth.account.id);
        const old=store.db.prepare('SELECT reading_font FROM user_preferences WHERE principal=?').get(digest(teacherKey));
        if(old&&!store.db.prepare('SELECT 1 FROM user_preferences WHERE principal=?').get('account:'+requestAuth.account.id))store.savePreferences('account:'+requestAuth.account.id,old.reading_font);
        return accounts.issue(accounts.account(requestAuth.account.id),requestAuth.via,res);
      });
    }
    if(action==='listAccounts'){
      teacherOnly(auth);return {accounts:store.db.prepare('SELECT id,email,nickname,role FROM accounts WHERE disabled=0 ORDER BY created,id').all().map(a=>({...a,folderIds:store.db.prepare('SELECT folder FROM account_space_bindings WHERE account=? ORDER BY folder').all(a.id).map(r=>r.folder),spaces:accounts.folders(a).map(f=>({id:f.id,name:f.name,kind:f.kind}))}))};
    }
    if(action==='finishMigration'){
      assertWritable();if(!auth.account||!auth.teacher||body.confirm!==true)throw new HttpError(403,'Подтвердите завершение перехода из защищённого аккаунта');
      accounts.assertMfa(accounts.sessionById(auth.sessionId));
      store.db.prepare("INSERT INTO settings(name,value) VALUES('legacy-auth-disabled','true') ON CONFLICT(name) DO UPDATE SET value='true'").run();
      return {ok:true,legacyAllowed:false};
    }
    if(action==='bindAccountSpaces'){teacherOnly(auth);assertWritable();store.transaction(()=>accounts.bind(body.accountId,body.folderIds));return {ok:true};}
    if(action==='createInvitation'){
      teacherOnly(auth);assertWritable();const ids=body.folderIds;
      if(!Array.isArray(ids)||!ids.length||ids.length>200||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'))throw new HttpError(400,'Выберите пространства');
      ids.forEach(id=>store.folder(id));const ttl=body.expiresIn??86400;
      let targetEmail=null,targetAccount=null;
      if(body.targetAccountId!==undefined){if(typeof body.targetAccountId!=='string')throw new HttpError(400,'Проверьте аккаунт приглашённого');accounts.account(body.targetAccountId);targetAccount=body.targetAccountId;}
      if(body.targetEmail!==undefined){if(typeof body.targetEmail!=='string'||body.targetEmail.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.targetEmail))throw new HttpError(400,'Проверьте почту приглашённого');targetEmail=body.targetEmail.trim().toLowerCase();}
      if(!targetEmail&&!targetAccount)throw new HttpError(400,'Укажите получателя приглашения');
      if(!Number.isInteger(ttl)||ttl<60||ttl>604800)throw new HttpError(400,'Проверьте срок приглашения');
      const code=crypto.randomBytes(32).toString('base64url'),expiresAt=now()+ttl*1000;
      store.db.prepare('INSERT INTO account_invitations(hash,folders,expires,created_by,target_email,target_account) VALUES(?,?,?,?,?,?)').run(digest(code),JSON.stringify(ids),expiresAt,auth.principal,targetEmail,targetAccount);
      return {invitationCode:code,expiresAt};
    }
    if(action==='acceptInvitation'){
      assertWritable();if(!auth.account)throw new HttpError(401,'Сначала войдите в аккаунт');
      if(typeof body.invitationCode!=='string')throw new HttpError(400,'Проверьте приглашение');
      return store.transaction(()=>{const invitation=store.db.prepare('SELECT * FROM account_invitations WHERE hash=? AND used=0 AND expires>?').get(digest(body.invitationCode),now());
        if(!invitation)throw new HttpError(403,'Приглашение использовано или истекло');
        if((invitation.target_account&&invitation.target_account!==auth.account.id)||(invitation.target_email&&invitation.target_email!==auth.account.email)||(!invitation.target_account&&!invitation.target_email))throw new HttpError(403,'Приглашение предназначено другому человеку');
        const current=store.db.prepare('SELECT folder FROM account_space_bindings WHERE account=?').all(auth.account.id).map(r=>r.folder);
        accounts.bind(auth.account.id,[...new Set([...current,...JSON.parse(invitation.folders)])]);
        store.db.prepare('UPDATE account_invitations SET used=1 WHERE hash=?').run(invitation.hash);return {ok:true};});
    }
    if (action === 'library') {
      const folders = auth.teacher ? store.folders({ includeArchived: true }) : auth.account?accounts.folders(auth.account):body.includeSpaces === true
        ? [auth.own, ...store.accessibleSpaces(auth.own.id).filter(f => f.id !== auth.own.id)] : [auth.own];
      return { role: auth.teacher ? 'teacher' : 'student', preferences:store.preferences(auth.principal), ...(auth.account?{account:{id:auth.account.id,email:auth.account.email,nickname:auth.account.nickname,role:auth.account.role},ownIds:folders.filter(f=>f.kind==='individual').map(f=>f.id)}:{}), ...(!auth.teacher&&auth.own.id ? {ownId: auth.own.id} : {}),
        students: folders.map(f => ({ id: f.id, name: f.name, kind: f.kind, songOrder:store.songOrder(auth.principal,f.id), ...store.aliases(f),
        ...(auth.teacher ? { key: f.key, members: store.members(f.id), ...(f.kind!=='individual'?{accountParticipants:accounts.participants(f.id)}:{}), ...(f.archived_at ? { archivedAt: f.archived_at } : {}) } : {}), ...store.folderData(f.id) })) };
    }
    if(action==='getPreferences')return {preferences:store.preferences(auth.principal)};
    if(action==='setSongOrder') {
      assertWritable(); const folder=folderFor(auth,body.folder),order=body.order;
      if(!Array.isArray(order)||order.length>5000||order.some(key=>typeof key!=='string'||!key||key.length>255)||new Set(order).size!==order.length)throw new HttpError(400,'Проверьте порядок песен');
      const keys=new Set(store.folderData(folder.id).files.map(file=>normalizedSongKey(parseFileName(file.name).title)));
      if(order.some(key=>!keys.has(key)))throw new HttpError(409,'Список песен изменился. Обновите страницу.');
      return {order:store.transaction(()=>store.saveSongOrder(auth.principal,folder.id,order))};
    }
    if(action==='spaceLink'){
      const folder=folderFor(auth,body.folder),alias=store.aliases(folder).alias;
      const origin=['135.106.183.211','sadzvuka.ru','www.sadzvuka.ru'].includes(new URL(baseUrl).hostname)?'https://sadzvuka.ru':baseUrl.replace(/\/$/,'');
      return {href:`${origin}/#/space/${encodeURIComponent(alias)}`};
    }
    if(action==='setPreferences') {
      assertWritable(); return {preferences:store.transaction(()=>store.savePreferences(auth.principal,body.readingFont))};
    }
    if(action==='resolveSpace') {
      if(typeof body.alias!=='string'||body.alias.length>150)throw new HttpError(400,'Некорректная ссылка пространства');
      const row=store.db.prepare('SELECT folder FROM folder_aliases WHERE alias=?').get(body.alias);
      if(!row)throw new HttpError(404,'Пространство не найдено');
      const folder=folderFor(auth,row.folder);return {id:folder.id,...store.aliases(folder)};
    }
    if(action==='waveform'||action==='renderAudio') {
      const folder=folderFor(auth,body.folder), name=existingName(body.name), source=store.file(folder.id,name);
      if(!AUDIO_EXT.test(name))throw new HttpError(400,'Выберите аудиозапись');
      const recheck=()=>{
        const currentAuth=authenticate(body.key,requestAuth), currentFolder=folderFor(currentAuth,folder.id), current=store.file(folder.id,name);
        if(!auth.teacher && (currentFolder.access_version!==folder.access_version || currentAuth.own.access_version!==auth.own.access_version))throw new HttpError(403,'Доступ изменился — откройте запись заново');
        if(current.blob!==source.blob||current.modified!==source.modified)throw new HttpError(409,'Аудиозапись изменилась. Откройте её заново');
        return {auth:currentAuth,folder:currentFolder};
      };
      if(action==='waveform') {
        const release=quotas.acquireHeavy();
        try{const wave=await processor.waveform(store.blobPath(source.blob),source.blob);recheck();return wave;}finally{release();}
      }
      const settings=renderSettings(body);
      if(body.publish!==undefined && typeof body.publish!=='boolean')throw new HttpError(400,'Некорректный режим публикации');
      if(body.publish){teacherOnly(auth);assertWritable();}
      if(settings.semitones===0&&settings.speed===1) {
        if(body.publish)throw new HttpError(400,'Измените высоту или скорость новой версии');
        return {href:`${baseUrl}/media?token=${sign(mediaPayload(auth,folder,name))}`,name:namedDownload(folder,name),published:false};
      }
      const parsed=parseFileName(name), shift=`${settings.semitones>0?'+':''}${settings.semitones} пт`, tempo=settings.speed===1?'':` · ${settings.speed}×`;
      const fileName=cleanName(buildFileName(parsed.title.slice(0,70),parsed.kind,[parsed.label.slice(0,25),shift+tempo].filter(Boolean).join(' · '),'.mp3'));
      const release=quotas.acquireHeavy();let rendered;
      try{rendered=await processor.render(store.blobPath(source.blob),source.blob,settings);}finally{release();}
      const latest=recheck();
      if(body.publish) {
        teacherOnly(latest.auth);assertWritable();
        // Exclusive new version: an existing recording is never overwritten.
        const copied=await store.putFile(rendered.path);recheck();
        store.transaction(()=>{
          recheck();store.saveFile(folder.id,fileName,copied,false);
          const meta=store.meta(folder.id),id=normalizedSongKey(parsed.title),entry=meta.songs[id]??={};
          const binding=timingForTrack(entry,name);let lyrics;
          if(binding)try{lyrics=store.file(folder.id,binding.lyrics);}catch(error){if(error.status!==404)throw error;}
          inheritTrackMetadata(entry,source,store.file(folder.id,fileName),settings,lyrics);
          store.saveMeta(folder.id,meta);
        });
      }
      const payload={...mediaPayload(latest.auth,latest.folder,name,'rendered'),download:body.download===true,sourceBlob:source.blob,sourceModified:source.modified,cacheKey:rendered.key,downloadName:namedDownload(folder,fileName)};
      return {href:`${baseUrl}/rendered?token=${sign(payload)}`,name:payload.downloadName,fileName,published:!!body.publish};
    }
    if (action === 'url' || action === 'uploadUrl') {
      const folder = folderFor(auth, body.folder, action === 'uploadUrl'), name = action === 'url' ? existingName(body.name) : cleanName(body.name);
      if (name === META_NAME) throw new HttpError(403, 'Служебный файл');
      if(action==='uploadUrl') pupilTextOnly(auth.teacher,name);
      if (action === 'uploadUrl') assertWritable(); else store.file(folder.id, name);
      const purpose = action === 'url' ? 'media' : 'upload';
      const payload = { purpose, folder: folder.id, name, principal: auth.principal, accessVersion: folder.access_version,
        ...(auth.account?{accountId:auth.account.id,accountVersion:auth.account.access_version,sessionId:auth.sessionId,teacher:auth.teacher}:{legacyPrincipal:auth.teacher?digest(teacherKey):digest(auth.own.key),...(!auth.teacher?{memberId:auth.own.id,memberVersion:auth.own.access_version}:{})}),
        expires: Date.now() + (purpose === 'media' ? 3600000 : 900000), nonce: crypto.randomUUID(), overwrite: !!body.overwrite };
      if(purpose==='upload')payload.uploadVersion=store.db.prepare('SELECT blob,modified FROM files WHERE folder=? AND name=? AND deleted=0').get(folder.id,name)||null;
      else payload.download=body.download===true;
      return { href: `${baseUrl}/${purpose}?token=${sign(payload)}`, ...(purpose==='media'?{name:namedDownload(folder,name)}:{}) };
    }
    assertWritable();
    return store.transaction(() => {
      switch (action) {
        case 'editSong': {
          const id=songKey(body.song), folder=folderFor(auth,body.folder);
          if (!auth.teacher) {
            if(body.name!==undefined)throw new HttpError(403,'Название изменяет преподаватель');
            if(body.patch!==undefined) {
              if(!body.patch||typeof body.patch!=='object'||Array.isArray(body.patch)||Object.keys(body.patch).some(key=>!['notes','translation','author'].includes(key)))throw new HttpError(403,'Недоступные поля песни');
              if(Object.hasOwn(body.patch,'notes'))folderFor(auth,body.folder,true);
            }
          }
          if (body.lyrics) saveLyrics(store,folder,body.lyrics);
          if (body.patch) {
            const meta=store.meta(folder.id); meta.songs??={};
            const patch=cleanPatch({notes:body.patch.notes,translation:body.patch.translation,author:body.patch.author});
            for(const key of Object.keys(patch)) if(body.expectedPatch && Object.hasOwn(body.expectedPatch,key) && (meta.songs[id]?.[key]??'')!==body.expectedPatch[key]) throw new HttpError(409,'Данные песни уже изменились. Обновите песню');
            meta.songs[id]={...(meta.songs[id]||{}),...patch}; store.saveMeta(folder.id,meta);
          }
          if(auth.teacher && body.name) renameSong(store,folder,{song:id,name:body.name});
          break;
        }
        case 'renameSong': {
          teacherOnly(auth); songKey(body.song);
          renameSong(store, folderFor(auth, body.folder, true), body); break;
        }
        case 'saveLyrics': {
          const folder = folderFor(auth, body.folder);
          saveLyrics(store, folder, body); break;
        }
        case 'saveTimings': {
          songKey(body.song);
          const folder = folderFor(auth, body.folder);
          saveTimings(store, folder, body); break;
        }
        case 'setSpaceMembers': {
          teacherOnly(auth);
          store.setMembers(body.folder, body.kind, body.members); break;
        }
        case 'saveText': {
          const folder = folderFor(auth, body.folder, true), name = cleanName(body.name), text = String(body.text ?? '');
          if (!/\.txt$/i.test(name) || Buffer.byteLength(text) > 1048576) throw new HttpError(400, 'Некорректный текстовый файл');
          store.saveFile(folder.id, name, store.putBytes(Buffer.from(text))); break;
        }
        case 'rename': {
          const f = folderFor(auth, body.folder, true), oldName = existingName(body.name), name = cleanName(body.newName);
          if ([oldName, name].includes(META_NAME)) throw new HttpError(403, 'Служебный файл');
          pupilTextOnly(auth.teacher,oldName); pupilTextOnly(auth.teacher,name);
          const old = store.file(f.id, oldName);
          if (oldName === name) break;
          store.saveFile(f.id, name, old, false,old.modified);
          store.db.prepare('UPDATE files SET deleted=1 WHERE folder=? AND name=?').run(f.id, oldName);
          const meta=store.meta(f.id),beforeMeta=JSON.stringify(meta),files=store.folderData(f.id).files;for(const entry of Object.values(meta.songs))renameTrackMetadata(entry,[[oldName,name]],files);if(JSON.stringify(meta)!==beforeMeta)store.saveMeta(f.id,meta);
          store.audit('file-rename', { folder: f.id, oldName, name }); break;
        }
        case 'delete': {
          const f = folderFor(auth, body.folder, true), file = store.file(f.id, body.name);
          if (file.name === META_NAME) throw new HttpError(403, 'Служебный файл');
          pupilTextOnly(auth.teacher,file.name);
          store.audit('file-delete', file);
          store.db.prepare('UPDATE files SET deleted=1 WHERE folder=? AND name=?').run(f.id, file.name);
          const meta=store.meta(f.id),beforeMeta=JSON.stringify(meta);for(const entry of Object.values(meta.songs))removeTrackMetadata(entry,file.name);if(JSON.stringify(meta)!==beforeMeta)store.saveMeta(f.id,meta);break;
        }
        case 'copyTo': {
          teacherOnly(auth);
          const from = folderFor(auth, body.folder, true), to = folderFor(auth, body.to, true);
          if (!Array.isArray(body.names) || body.names.length > 300) throw new HttpError(400, 'Некорректный список файлов');
          for (const name of body.names) {
            if (cleanName(name) === META_NAME) throw new HttpError(403, 'Служебный файл');
            const source = store.file(from.id, name);
            try { store.file(to.id, name); } catch (error) { if (error.status !== 404) throw error; store.saveFile(to.id, name, source, false); }
          }
          const key = songKey(body.song), src = store.meta(from.id).songs[key];
          if (src) {
            const dst = store.meta(to.id); dst.songs = dictionary(dst.songs);
            const { impulse, ...rest } = src;
            dst.songs[key] = { ...rest, ...dst.songs[key] }; store.saveMeta(to.id, dst);
          }
          break;
        }
        case 'saveMeta': {
          if(body.patch?.tonality!==undefined)teacherOnly(auth);
          const f = folderFor(auth, body.folder, true), key = songKey(body.song), meta = store.meta(f.id);
          meta.songs = dictionary(meta.songs);
          if (body.remove) delete meta.songs[key];
          else {
            const entry = meta.songs[key] || {}, patch = cleanPatch(body.patch), tempo = dictionary(entry.tempo),tonality=dictionary(entry.tonality);
            for(const [file,value]of Object.entries(patch.tonality??{})){if(value){store.file(f.id,file);if(!AUDIO_EXT.test(file))throw new HttpError(400,'Выберите аудиозапись');tonality[file]=value;}else delete tonality[file];}
            for (const [file, value] of Object.entries(patch.tempo || {})) { if (value) tempo[file] = value; else delete tempo[file]; }
            for (const [oldName, name] of Object.entries(body.renameFiles || {})) {
              if (tempo[oldName]) { tempo[cleanName(name)] = tempo[oldName]; delete tempo[oldName]; }
            }
            const next = { ...entry, ...patch, tempo,tonality }, target = body.renameTo ? songKey(body.renameTo) : key;
            renameTrackMetadata(next,Object.entries(body.renameFiles??{}).map(([oldName,name])=>[oldName,cleanName(name)]),store.folderData(f.id).files);
            for (const k of Object.keys(next)) if (next[k] === '' || (['tempo','tonality'].includes(k) && !Object.keys(next[k]).length)) delete next[k];
            if (target !== key) delete meta.songs[key];
            if (Object.keys(next).length) meta.songs[target] = next; else delete meta.songs[target];
          }
          store.saveMeta(f.id, meta); break;
        }
        case 'createStudent': {
          teacherOnly(auth);
          store.db.prepare('INSERT INTO folders(id,name,key) VALUES(?,?,?)').run(crypto.randomUUID(), cleanName(body.name), newKey());
          store.audit('folder-create', {}); break;
        }
        case 'renameStudent': {
          teacherOnly(auth); const f = folderFor(auth, body.folder, true);
          store.audit('folder-rename', { id: f.id, previous: f.name });
          store.ensureAlias(f);
          store.db.prepare('UPDATE folders SET name=? WHERE id=?').run(cleanName(body.newName), f.id);
          store.ensureAlias(store.folder(f.id)); break;
        }
        case 'archiveStudent': {
          teacherOnly(auth); const f = folderFor(auth, body.folder, true);
          if (!f.archived_at) {
            store.audit('folder-archive', { id: f.id });
            store.db.prepare('UPDATE folders SET archived_at=?,access_version=access_version+1 WHERE id=?').run(new Date().toISOString(), f.id);
            store.db.prepare('UPDATE accounts SET access_version=access_version+1 WHERE id IN (SELECT account FROM account_space_bindings WHERE folder=?)').run(f.id);
            if(f.kind==='individual')accounts.revokeInheritedForArchivedMember(f.id);
          }
          break;
        }
        case 'restoreStudent': {
          teacherOnly(auth); const f = folderFor(auth, body.folder, true);
          if (f.archived_at) {
            store.audit('folder-restore', { id: f.id, archivedAt: f.archived_at });
            store.db.prepare('UPDATE folders SET archived_at=NULL,access_version=access_version+1 WHERE id=?').run(f.id);
            store.db.prepare('UPDATE accounts SET access_version=access_version+1 WHERE id IN (SELECT account FROM account_space_bindings WHERE folder=?)').run(f.id);
          }
          break;
        }
        case 'deleteStudent': {
          teacherOnly(auth); const f = folderFor(auth, body.folder, true);
          if(!f.archived_at)throw new HttpError(409,'Сначала отправьте пространство в архив');
          if(body.confirmName!==f.name)throw new HttpError(400,'Подтвердите название удаляемого пространства');
          store.audit('folder-delete', f);
          // Keep file contents and history for backups; remove the space from use.
          store.db.prepare('UPDATE folders SET deleted=1,access_version=access_version+1 WHERE id=?').run(f.id);
          store.db.prepare('UPDATE accounts SET access_version=access_version+1 WHERE id IN (SELECT account FROM account_space_bindings WHERE folder=?)').run(f.id);
          if(f.kind==='individual')accounts.revokeInheritedForArchivedMember(f.id);
          break;
        }
        case 'resetLink': {
          teacherOnly(auth); const f = folderFor(auth, body.folder, true), key = newKey();
          store.audit('link-reset', f);
          store.db.prepare('UPDATE folders SET key=? WHERE id=?').run(key, f.id);
          return { key };
        }
        default: throw new HttpError(400, 'Неизвестное действие');
      }
      return { ok: true };
    });
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const origin = req.headers.origin;
    if (origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, Authorization, X-CSRF-Token');
      res.setHeader('Access-Control-Allow-Credentials','true');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
    }
    let temporary, claimedUpload, receivedUploadBytes=0;
    try {
      if (origin && !allowed.has(origin)) throw new HttpError(403, 'Источник запроса не разрешён');
      const url = new URL(req.url, baseUrl);
      if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
      if(url.pathname==='/api'||url.pathname.startsWith('/auth/'))quotas.globalRequest();
      if (url.pathname === '/healthz' && req.method === 'GET') {
        store.db.prepare('SELECT 1').get(); res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, readOnly })); return;
      }
      if(url.pathname.startsWith('/auth/')){
        const current=accounts.session(req,{optional:true});
        quotas.request(current?'account:'+current.account.id:'auth:'+req.socket.remoteAddress,'api',{global:false});
        if(readOnly&&(req.method!=='GET'||url.pathname.startsWith('/auth/yandex/')))assertWritable();
        if(req.method==='POST'&&current)accounts.csrf(req,current,allowed);
        // Login has no existing session CSRF token, but a cross-site browser
        // POST is still rejected; native clients send no Origin header.
        if(req.method==='POST'&&!current&&req.headers.cookie&& !allowed.has(origin))throw new HttpError(403,'Источник запроса не разрешён','CSRF_INVALID');
        let body={};if(req.method==='POST'){
          const chunks=[];let count=0;for await(const chunk of req){count+=chunk.length;if(count>16384)throw new HttpError(413,'Запрос слишком большой');chunks.push(chunk);}
          try{body=JSON.parse(Buffer.concat(chunks).toString()||'{}');}catch{throw new HttpError(400,'Некорректный JSON');}
          if(!body||typeof body!=='object'||Array.isArray(body))throw new HttpError(400,'Некорректный запрос');
        }
        const result=await accounts.route(req,res,url,body,allowed);
        if(!res.writableEnded){res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(result));}return;
      }
      if (url.pathname === '/api' && req.method === 'POST') {
        let bytes = 0; const chunks = [];
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 2097152) throw new HttpError(413, 'Запрос слишком большой'); chunks.push(chunk); }
        let body; try { body = JSON.parse(Buffer.concat(chunks)); } catch { throw new HttpError(400, 'Некорректный JSON'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Некорректный запрос');
        const current=accounts.session(req,{optional:true});
        if(current)accounts.csrf(req,current,allowed);
        let auth;try{auth=authenticate(body.key,current);}catch(error){quotas.request('unauth:'+req.socket.remoteAddress,'api',{global:false});throw error;}quotas.request(auth.principal,'api',{global:false});
        const result = await handle(body,current,req,res);
        res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(result)); return;
      }
      if (['/media','/rendered'].includes(url.pathname) && ['GET','HEAD'].includes(req.method)) {
        const derived=url.pathname==='/rendered', payload = verify(url.searchParams.get('token'), derived?'rendered':'media');
        const budgetPrincipal=ticketBudget(payload);quotas.request(budgetPrincipal,'media');
        let file = store.file(payload.folder, payload.name), location=store.blobPath(file.blob);
        if(derived) {
          if(file.blob!==payload.sourceBlob||file.modified!==payload.sourceModified)throw new HttpError(403,'Исходная запись изменилась');
          location=processor.cachedPath(payload.cacheKey);
          let stat;try{stat=await fsp.stat(location);}catch{throw new HttpError(410,'Подготовленная запись устарела — измените высоту заново');}
          await fsp.utimes(location,new Date(),new Date());
          file={name:payload.downloadName,size:stat.size};
        }
        const handle = await fsp.open(location, 'r');
        try {
          let start = 0, end = file.size - 1, partial = false;
          if (req.headers.range) {
            const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
            if (!m || (!m[1] && !m[2]) || file.size === 0) { res.setHeader('Content-Range', `bytes */${file.size}`); throw new HttpError(416, 'Неверный диапазон'); }
            if (!m[1]) { const suffix = Number(m[2]); start = Math.max(0, file.size - suffix); }
            else { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= file.size) { res.setHeader('Content-Range', `bytes */${file.size}`); throw new HttpError(416, 'Неверный диапазон'); }
            partial = true;
          }
          const type = ({ '.mp3':'audio/mpeg', '.wav':'audio/wav', '.m4a':'audio/mp4', '.aac':'audio/aac', '.ogg':'audio/ogg', '.oga':'audio/ogg', '.opus':'audio/ogg', '.flac':'audio/flac', '.webm':'audio/webm', '.pdf':'application/pdf', '.txt':'text/plain; charset=utf-8', '.json':'application/json' })[path.extname(file.name).toLowerCase()] || 'application/octet-stream';
          if(req.method!=='HEAD'&&file.size>0&&quotas.enabled){
            const length=end-start+1;if(length>1073741824)throw new HttpError(413,'Запросите файл диапазонами не больше 1 ГиБ');
            quotas.checkBytes(budgetPrincipal,ticketTeacher(payload),length);
          }
          res.setHeader('Content-Type', type); res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`);
          res.setHeader('Content-Length', file.size === 0 ? 0 : end - start + 1);
          if (partial) res.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
          res.statusCode = partial ? 206 : 200;
          if (req.method === 'HEAD' || file.size === 0) res.end();
          else {
            const teacher=ticketTeacher(payload);
            // All media bytes use the same budget; a download flag never makes
            // streaming free. Existing playback tickets stay compatible.
            const release=quotas.open(budgetPrincipal,teacher,payload.download===true||!req.headers.range);
            try{await pipeline(handle.createReadStream({start,end,autoClose:false}),quotas.meter(budgetPrincipal,teacher,()=>verify(url.searchParams.get('token'),derived?'rendered':'media')),res);}finally{release();}
          }
        } finally { await handle.close(); }
        return;
      }
      if (url.pathname === '/upload' && req.method === 'PUT') {
        assertWritable(); const payload = verify(url.searchParams.get('token'), 'upload');
        if(!payload.accountId&&!payload.legacyPrincipal)payload.legacyPrincipal=payload.principal;
        payload.principal=ticketBudget(payload);
        const declared = req.headers['content-length']===undefined ? maxUpload : Number(req.headers['content-length']);
        if (!Number.isSafeInteger(declared) || declared<0 || declared > maxUpload) throw new HttpError(413, 'Файл слишком большой');
        store.claimUpload(payload,declared,limits); claimedUpload=payload.nonce;
        const disk=fs.statfsSync(directory);
        const reserved=store.db.prepare('SELECT COALESCE(SUM(bytes),0) AS bytes FROM used_uploads WHERE active=1 AND started>?').get(Date.now()-limits.activeLeaseMs).bytes;
        if (disk.bavail * disk.bsize < reserved + 1073741824) throw new HttpError(507, 'Недостаточно свободного места');
        temporary = path.join(directory, 'tmp', crypto.randomUUID());
        const sha = crypto.createHash('sha256'); let size = 0;
        const meter = new Transform({ transform(chunk, _, done) { receivedUploadBytes+=chunk.length;try{size=checkedUploadSize(size,chunk.length,Math.min(declared,ticketTeacher(payload)?maxUpload:1048576));sha.update(chunk);done(null,chunk);}catch(error){done(error);} } });
        await pipeline(req,quotas.meter(payload.principal,false,()=>verify(url.searchParams.get('token'),'upload'),{chargeBytes:false}), meter, fs.createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
        const input=await fsp.open(temporary,'r');let isPdf;
        try{const header=Buffer.alloc(5);await input.read(header,0,5,0);isPdf=header.toString()==='%PDF-';}finally{await input.close();}
        const uploadTeacher=ticketTeacher(payload);
        if(isPdf&&!uploadTeacher)throw new HttpError(403,'PDF загружает преподаватель');
        if(/\.pdf$/i.test(payload.name)!==isPdf)throw new HttpError(400,isPdf?'У PDF-файла должно быть расширение .pdf':'Выберите настоящий PDF-файл');
        if (!uploadTeacher) {
          if (size>1048576) throw new HttpError(413,'Текстовый файл слишком большой');
          const bytes=await fsp.readFile(temporary);
          try { new TextDecoder('utf-8',{fatal:true}).decode(bytes); } catch { throw new HttpError(400,'Выберите текст UTF-8'); }
          if (bytes.includes(0)) throw new HttpError(400,'Выберите текстовый файл');
        }
        const hash = sha.digest('hex'), target=store.blobPath(hash); let created=false;
        try {
          // Synchronous transaction: no request can observe an uncommitted blob.
          store.transaction(() => {
            verify(url.searchParams.get('token'), 'upload');
            store.saveFile(payload.folder, payload.name, { blob: hash, size }, payload.overwrite);
            try { fs.linkSync(temporary,target); created=true; } catch(error) { if(error.code!=='EEXIST')throw error; }
            store.db.prepare('UPDATE used_uploads SET bytes=? WHERE nonce=?').run(size,payload.nonce);
          });
        } catch(error) {
          if(created) fs.rmSync(target,{force:true});
          throw error;
        }
        // The file is committed. A failed unlink must not turn a successful
        // one-use upload into a misleading 500 response.
        await fsp.rm(temporary,{force:true}).catch(error=>console.error('Upload temporary cleanup failed:',error.code||error.name)); temporary=null;
        res.setHeader('Content-Type','application/json'); res.end('{"ok":true}'); return;
      }
      throw new HttpError(404, 'Не найдено');
    } catch (error) {
      if (temporary) await fsp.rm(temporary, { force: true }).catch(() => {});
      if (res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      const conflict = /UNIQUE constraint failed/.test(error.message);
      const status = error instanceof HttpError ? error.status : conflict ? 409 : 500;
      if(status===429)res.setHeader('Retry-After',String(error.retryAfter||60));
      if (status === 500) console.error('Request failed:', error.code || error.name);
      res.removeHeader('Content-Length'); res.setHeader('Content-Type','application/json; charset=utf-8');
      res.writeHead(status).end(JSON.stringify({error: error instanceof HttpError ? error.message : conflict ? 'Такое имя уже существует' : 'Внутренняя ошибка',
        ...(error instanceof HttpError && error.code?{code:error.code}:{}),
        ...(error instanceof HttpError && error.code==='PERSONAL_ACCESS_REQUIRED' && error.spaceId?{spaceId:error.spaceId}:{})}));
    } finally {
      if (claimedUpload) store.db.prepare('UPDATE used_uploads SET active=0,bytes=? WHERE nonce=?').run(receivedUploadBytes,claimedUpload);
    }
  });
  server.requestTimeout = uploadRequestTimeout; server.headersTimeout = 30000;
  server.on('close',()=>processor.close());
  return { server, store, processor, accounts, quotas };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, store } = createApp({ directory: process.env.DATA_DIR || '/var/lib/songs', teacherKey: process.env.TEACHER_KEY,
    signingKey: process.env.SIGNING_KEY, baseUrl: process.env.BASE_URL, readOnly: process.env.READ_ONLY !== 'false',
    origins: (process.env.ALLOWED_ORIGINS || '').split(',').filter(Boolean),authOptions:{sendEmail:configuredEmail(),yandex:configuredYandex(),mfaEncryptionKey:process.env.AUTH_MFA_ENCRYPTION_KEY} });
  if (!store.db.prepare('SELECT 1 FROM settings WHERE name=?').get('source-captured-at')) {
    store.close(); throw new Error('Verified library import is required before starting the production service');
  }
  server.listen(Number(process.env.PORT || 3000), '127.0.0.1', () => console.log('Songs API listening on loopback'));
  const stop = () => server.close(() => { store.close(); process.exit(0); });
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

