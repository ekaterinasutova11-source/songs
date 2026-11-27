// Browser sessions stay in HttpOnly cookies; only the CSRF token is readable here.
import {sessionLabel} from './session-label.js';
let state = {loaded:false,authenticated:false,user:null,csrfToken:null,capabilities:{email:false,yandex:false},legacyAllowed:true};
let loading;
let revision=0;
const listeners=new Set();
export function onAccountSessionChange(listener){listeners.add(listener);return ()=>listeners.delete(listener);}
export const accountState = () => state;
export function acceptAccountSession(value) {
  if (typeof value?.authenticated !== 'boolean') return state;
  state = {...state,...value,loaded:true};
  if (!state.authenticated) state = {...state,user:null,csrfToken:null};
  revision++;for(const listener of listeners)listener(state);
  return state;
}
export async function accountRequest(action, body) {
  if (!/^[a-z][a-z0-9/-]*$/.test(action)) throw new Error('Некорректное действие входа');
  const headers = {'Accept':'application/json'};
  if (body !== undefined) {
    headers['Content-Type']='application/json';
    if (state.csrfToken) headers['X-CSRF-Token']=state.csrfToken;
  }
  let response;const started=revision;
  try { response=await fetch(`/auth/${action}`,{method:body===undefined?'GET':'POST',headers,credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000)}); }
  catch { throw new Error('Нет связи с сервером. Вход и введённые данные сохранены — попробуйте ещё раз.'); }
  const value=await response.json().catch(()=>({error:'Сервер вернул неверный ответ'}));
  if (!response.ok) {
    const error=new Error(value.error||'Не удалось выполнить действие');
    error.status=response.status;error.code=value.code;
    const seconds=Number(response.headers?.get('Retry-After'));
    error.retryAfter=Number.isFinite(seconds)&&seconds>0?seconds:0;
    if(error.retryAfter)error.message+=` Повторите через ${Math.ceil(error.retryAfter)} сек.`;
    throw error;
  }
  if(action!=='session'||revision===started)acceptAccountSession(value);return value;
}
export async function loadAccountSession(force=false) {
  if(!force&&state.loaded)return state;
  if(loading)return loading;
  loading=accountRequest('session').then(()=>state).finally(()=>{loading=null;});
  return loading;
}
const dateText=value=>new Date(value).toLocaleString('ru-RU');

export function createAccountViews({h,onAuthenticated,onLogout,callApi,copyText,getSpaces}) {
  const errorText=(status,error)=>{status.textContent=error.message||'Действие не выполнено. Повторите позже.';};
  const field=(label,input)=>h('label',{class:'dialog-field'},label,input);
  const card=(...children)=>h('section',{class:'account-card card'},...children);
  function login(){
    const email=h('input',{class:'field',type:'email',autocomplete:'email',required:true,'aria-label':'Электронная почта'});
    const nickname=h('input',{class:'field',type:'text',autocomplete:'nickname',maxlength:60,'aria-label':'Никнейм'});
    const code=h('input',{class:'field',type:'text',inputmode:'numeric',autocomplete:'one-time-code',maxlength:8,pattern:'[0-9]{6,8}','aria-label':'Код из письма'});
    const status=h('p',{class:'muted',role:'status','aria-live':'polite'});
    const second=h('div',{hidden:true},field('Код из письма',code));
    let challenge=null,nextSend=0,busy=false;
    const send=h('button',{class:'btn primary',type:'submit',disabled:!state.capabilities.email},'Получить код');
    const verify=h('button',{class:'btn primary',type:'button',hidden:true,onclick:async()=>{
      if(busy)return;if(!code.value.trim()){status.textContent='Введите код из письма.';code.focus();return;}if(!code.reportValidity())return;busy=true;verify.disabled=true;status.textContent='Проверяем код…';
      try{await accountRequest('email/verify',{challengeId:challenge,code:code.value.trim(),client:'web'});if(box.isConnected)await onAuthenticated();}
      catch(error){errorText(status,error);}finally{busy=false;verify.disabled=false;}
    }},'Войти');
    const editEmail=h('button',{class:'btn ghost',type:'button',hidden:true,onclick:()=>{if(busy)return;challenge=null;nextSend=0;code.value='';email.readOnly=false;nickname.readOnly=false;second.hidden=true;verify.hidden=true;editEmail.hidden=true;send.textContent='Получить код';status.textContent='';email.focus();}},'Изменить почту');
    const form=h('form',{class:'account-form',onsubmit:async event=>{
      event.preventDefault();if(busy)return;if(challenge&&code.value.trim()){verify.click();return;}
      if(Date.now()<nextSend){status.textContent=`Новый код можно запросить через ${Math.ceil((nextSend-Date.now())/1000)} сек.`;return;}
      if(!email.reportValidity())return;busy=true;send.disabled=true;status.textContent='Отправляем код…';
      try{
        const result=await accountRequest('email/start',{email:email.value.trim(),nickname:nickname.value.trim(),client:'web'});
        challenge=result.challengeId;nextSend=Date.now()+(result.retryAfter||60)*1000;
        if(!box.isConnected)return;email.readOnly=true;nickname.readOnly=true;second.hidden=false;verify.hidden=false;editEmail.hidden=false;send.textContent='Отправить код ещё раз';
        status.textContent='Код отправлен. Проверьте почту. Он действует 10 минут.';code.focus();
      }catch(error){errorText(status,error);}finally{busy=false;send.disabled=!state.capabilities.email;}
    }},field('Почта',email),field('Никнейм — для нового аккаунта',nickname),second,h('div',{class:'account-actions'},send,verify,editEmail));
    const box=card(h('p',{class:'eyebrow'},'Сад звука'),h('h1',{},'Вход в аккаунт'),
      h('p',{class:'muted'},'Один аккаунт для всех ваших пространств, сайта и приложения.'),form,
      state.capabilities.yandex&&h('button',{class:'btn',type:'button',onclick:()=>{location.assign('/auth/yandex/start?client=web');}},'Войти через Яндекс'),
      !state.capabilities.email&&!state.capabilities.yandex&&h('p',{class:'account-notice'},'Вход в аккаунты ещё настраивается. Прежние личные ссылки продолжают работать.'),status);
    return box;
  }
  function mfa(){
    const status=h('p',{class:'muted',role:'status'}),setup=h('div',{});
    const code=h('input',{class:'field',type:'text',autocomplete:'one-time-code','aria-label':'Код подтверждения',placeholder:'Код приложения или резервный код'});
    const submit=h('button',{class:'btn primary',type:'submit'},'Подтвердить');
    let enrolling=false;
    const form=h('form',{class:'account-form',onsubmit:async event=>{
      event.preventDefault();submit.disabled=true;
      try{
        const result=await accountRequest(enrolling?'mfa/confirm':'mfa/verify',{code:code.value.trim()});
        if(!box.isConnected)return;
        if(result.recoveryCodes?.length){
          form.hidden=true;setup.replaceChildren(h('h2',{},'Сохраните резервные коды'),
            h('p',{},'Каждый код можно использовать один раз, если приложение подтверждения недоступно.'),
            h('pre',{class:'recovery-codes'},result.recoveryCodes.join('\n')),
            h('button',{class:'btn',onclick:event=>copyText(result.recoveryCodes.join('\n'),event.currentTarget)},'Скопировать коды'),
            h('button',{class:'btn primary',onclick:()=>onAuthenticated()},'Коды сохранены — продолжить'));
          status.textContent='Защита включена. Эти резервные коды больше не показываются.';
        }else await onAuthenticated();
      }catch(error){errorText(status,error);}finally{submit.disabled=false;}
    }},field('Код подтверждения',code),submit);
    const start=h('button',{class:'btn',onclick:async()=>{
      start.disabled=true;
      try{
        const result=await accountRequest('mfa/setup',{});enrolling=true;
        setup.replaceChildren(h('p',{},'В приложении Authenticator добавьте новый аккаунт по ключу. Тип: по времени.'),
          h('code',{class:'mfa-secret'},result.secret),
          h('button',{class:'btn small',onclick:event=>copyText(result.secret,event.currentTarget)},'Скопировать ключ'));
        form.hidden=false;start.hidden=true;code.focus();
      }catch(error){errorText(status,error);start.disabled=false;}
    }},'Настроить подтверждение входа');
    form.hidden=!state.mfaEnabled;
    const box=card(h('h1',{},'Защита преподавательского аккаунта'),
      h('p',{},state.mfaEnabled?'Введите код приложения подтверждения или один резервный код.':'Добавим подтверждение входа через приложение Authenticator. Оно потребуется при новом входе.'),
      !state.mfaEnabled&&start,setup,form,status);
    return box;
  }
  function profile({legacyTeacherKey=null}={}){
    if(!state.authenticated)return login();
    if(state.mfaRequired)return mfa();
    const status=h('p',{class:'muted',role:'status'}),sessions=h('div',{class:'account-sessions'});
    const showSessions=async()=>{
      try{
        const result=await accountRequest('sessions');
        sessions.replaceChildren(h('h2',{},'Активные входы'),h('p',{class:'muted small'},'Здесь можно завершить вход на чужом или потерянном устройстве. Название определяется по сведениям браузера; точная модель может быть недоступна.'),...result.sessions.map(session=>h('div',{class:'account-session'},
          h('div',{},h('strong',{},sessionLabel(session)),session.current?' · это устройство':'',h('p',{class:'muted small'},`Вход: ${dateText(session.created)}`)),
          h('button',{class:'btn small',onclick:async event=>{
            const button=event.currentTarget;button.disabled=true;
            try{await accountRequest('sessions/revoke',{sessionId:session.id});if(session.current){acceptAccountSession({authenticated:false});await onLogout();}else await showSessions();}
            catch(error){errorText(status,error);button.disabled=false;}
          }},session.current?'Выйти здесь':'Завершить вход'))));
      }catch(error){errorText(status,error);}
    };
    return card(h('h1',{},state.user.nickname||'Мой аккаунт'),h('p',{},state.user.email||'Вход через Яндекс'),
      h('p',{class:'muted'},state.user.role==='teacher'?'Преподаватель':'Ученик'),
      legacyTeacherKey&&state.user.role!=='teacher'&&h('button',{class:'btn primary',onclick:async event=>{
        const button=event.currentTarget;button.disabled=true;
        try{acceptAccountSession(await callApi('claimOwner',{key:legacyTeacherKey}));await onAuthenticated();}
        catch(error){errorText(status,error);button.disabled=false;}
      }},'Связать с моим преподавательским доступом'),
      h('div',{class:'account-actions'},h('a',{class:'btn',href:'#/account'},'Мои пространства'),
        state.user.role==='teacher'&&h('a',{class:'btn',href:'#/account/access'},'Пользователи и доступ'),
        h('button',{class:'btn',onclick:showSessions},'Устройства'),
        h('button',{class:'btn ghost',onclick:async event=>{
          const button=event.currentTarget;button.disabled=true;try{await accountRequest('logout',{});acceptAccountSession({authenticated:false});await onLogout();}
          catch(error){errorText(status,error);button.disabled=false;}
        }},'Выйти из аккаунта')),sessions,status);
  }
  function management(){
    const status=h('p',{class:'muted',role:'status'}),list=h('div',{class:'account-list'});
    const spaces=getSpaces();
    async function load(){
      try{
        const result=await callApi('listAccounts');
        list.replaceChildren(...result.accounts.map(account=>{
          const checked=new Set(account.folderIds),isTeacher=account.role==='teacher';
          const choices=spaces.map(space=>h('label',{class:'account-space-option'},h('input',{type:'checkbox',value:space.id,checked:checked.has(space.id),disabled:isTeacher}),`${space.name}${space.archivedAt?' · архив':''}`));
          const localStatus=h('p',{class:'muted small',role:'status'});
          return h('section',{class:'account-person'},h('h2',{},account.nickname),h('p',{},account.email||'Яндекс ID'),
            isTeacher?h('p',{class:'muted'},'Преподаватель имеет доступ ко всем пространствам.'):h('fieldset',{},h('legend',{},'Разрешённые пространства'),choices),
            !isTeacher&&h('button',{class:'btn primary',onclick:async event=>{
              const button=event.currentTarget;button.disabled=true;
              const ids=choices.filter(label=>label.querySelector('input').checked).map(label=>label.querySelector('input').value);
              try{await callApi('bindAccountSpaces',{accountId:account.id,folderIds:ids});localStatus.textContent='Доступ сохранён.';}
              catch(error){errorText(localStatus,error);}finally{button.disabled=false;}
            }},'Сохранить доступ'),localStatus);
        }));
        if(!result.accounts.length)list.append(h('p',{class:'muted'},'Здесь появятся пользователи после первого подтверждённого входа.'));
      }catch(error){errorText(status,error);}
    }
    const email=h('input',{class:'field',type:'email',required:true,'aria-label':'Почта приглашённого'}),inviteResult=h('div',{});
    const inviteSpaces=spaces.filter(s=>!s.archivedAt).map(space=>h('label',{class:'account-space-option'},h('input',{type:'checkbox',value:space.id}),space.name));
    const invite=h('form',{class:'account-form',onsubmit:async event=>{
      event.preventDefault();const button=invite.querySelector('button[type=submit]');button.disabled=true;
      try{
        const ids=inviteSpaces.filter(label=>label.querySelector('input').checked).map(label=>label.querySelector('input').value);
        if(!ids.length)throw new Error('Выберите хотя бы одно пространство.');
        const result=await callApi('createInvitation',{folderIds:ids,targetEmail:email.value.trim(),expiresIn:86400});
        const href=`${location.origin}/#/invite/${encodeURIComponent(result.invitationCode)}`;
        inviteResult.replaceChildren(h('p',{},'Одноразовое приглашение на указанную почту. Действует сутки.'),
          h('textarea',{class:'field',readonly:true,'aria-label':'Ссылка приглашения',value:href},href),
          h('button',{class:'btn',type:'button','data-copy-url':href,onclick:event=>copyText(href,event.currentTarget)},'Скопировать приглашение'));
      }catch(error){errorText(status,error);}finally{button.disabled=false;}
    }},h('h2',{},'Пригласить пользователя'),field('Подтверждённая почта получателя',email),h('fieldset',{},h('legend',{},'Пространства'),inviteSpaces),h('button',{class:'btn',type:'submit'},'Создать приглашение'),inviteResult);
    const box=card(h('h1',{},'Пользователи и доступ'),h('p',{class:'muted'},'Здесь показаны аккаунты, вошедшие в «Сад звука». Имя получено при регистрации или из Яндекс ID и может отличаться от названия пространства. Галочки разрешают человеку доступ к выбранным личным и общим пространствам.'),
      h('button',{class:'btn',onclick:load},'Обновить список'),status,list,invite);
    queueMicrotask(load);return box;
  }
  function invitation(invitationCode){
    const status=h('p',{class:'muted',role:'status'});
    return card(h('h1',{},'Приглашение в Сад звука'),h('p',{},`Вы вошли как ${state.user.email||state.user.nickname}. Приглашение должно быть выдано этому аккаунту.`),
      h('button',{class:'btn primary',onclick:async event=>{
        const button=event.currentTarget;button.disabled=true;
        try{await callApi('acceptInvitation',{invitationCode});await onAuthenticated();}
        catch(error){errorText(status,error);button.disabled=false;}
      }},'Принять приглашение'),h('a',{class:'btn ghost',href:'#/account/settings'},'Мой аккаунт'),status);
  }
  return {login,profile,management,invitation,mfa};
}
