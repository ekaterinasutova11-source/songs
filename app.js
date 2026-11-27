import { attachAudioTools } from './audio-tools.js?v=polish066';
import { openTimingEditor } from './timing-editor.js?v=polish1';
import { call, setKey, setAccountCsrf, fileUrl, fileText, uploadFile, reserveFileUrl, storageState } from './api.js?v=accounts060';
import {accountState,accountRequest,acceptAccountSession,loadAccountSession,createAccountViews,onAccountSessionChange} from './account-auth.js?v=polish066';
import { groupSongs, variantName, songKey, buildFileName, retitleFileName, parseFileName, AUDIO_EXT, PDF_EXT } from './parse.js?v=release5';
import { NEW_DAYS, NEW_SINCE } from './config.js?v=domain1';
import { renderLyrics, renderedLyricLines, validateTimings, timingsForTrack, parseTimecode, formatTimecode, compactTimecode, editorToMarkup, COLORS, normalizeColor } from './lyrics.js?v=polish1';
import {attachLyricFollow} from './lyric-follow.js?v=polish1';
import {NOTE_NAMES,trackDescription,confirmedTonality,tonalityLabel} from './track-analysis.js?v=polish066';
import { StandaloneMetronome, DRUM_PATTERNS } from './metronome.js?v=polish066';
import { loadWaveform, drawWaveform } from './waveform.js?v=garden1';
import { attachMediaControls, playbackSession, primeAudio } from './media.js?v=mobile1';
import { parseRoute, studentPath, songPath, selectStudentSpace, canEditSpace, rememberPersonalAccount } from './navigation.js?v=accounts060';
import { readScale, applyScale, updateViewport } from './interface-scale.js?v=layout055';
import { attachProgress, attachWaveformSeek } from './player-progress.js?v=design1';
import {attachSongOrder} from './song-order.js?v=design2';
import { attachSelectionMenu } from './selection-menu.js?v=context2';
import { initAppearance, textPalette, markerPalette } from './appearance.js?v=comfort1';
initAppearance();
onAccountSessionChange(session=>setAccountCsrf(session.csrfToken));

const main = document.getElementById('main');
const headerBack=document.querySelector('.studio-back');
function updateBack(){const r=parseRoute(location.hash);headerBack.disabled=!r||(!r.song&&!r.folder&&!r.view);}
headerBack.addEventListener('click',()=>{
  const r=parseRoute(location.hash);if(!r)return;
  const goBack=()=>{
    dirtyEditors.clear();openEditor=null;
    if(r.song)location.hash=studentPath(r.mode==='t'?'teacher':'student',r.key,r.folder||ownId,ownId);
    else if(r.folder||r.view)location.hash=r.mode==='a'?'#/account':`#/${r.mode}/${r.key}`;
  };
  if(![...dirtyEditors].some(isDirty=>isDirty()))return goBack();
  if(document.querySelector('.leave-editor-dialog'))return;
  const dialog=h('dialog',{class:'archive-dialog leave-editor-dialog','aria-label':'Несохранённые изменения'},
    h('h2',{},'Выйти без сохранения?'),h('p',{},'В редакторе остались изменения. Можно продолжить редактирование или выйти без сохранения.'),
    h('div',{class:'student-actions'},h('button',{class:'btn ghost',autofocus:true,onclick:()=>dialog.close()},'Продолжить редактирование'),
      h('button',{class:'btn primary',onclick:()=>{dialog.close();goBack();}},'Выйти без сохранения')));
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();
});
window.addEventListener('hashchange',updateBack);updateBack();
window.addEventListener('resize',()=>updateViewport(document.documentElement));
new ResizeObserver(()=>{
  const factor=Number(document.documentElement.dataset.interfaceScale||100)/100;
  document.documentElement.style.setProperty('--header-height',`${document.querySelector('.studio-header').getBoundingClientRect().height/factor}px`);
}).observe(document.querySelector('.studio-header'));
let role = null;         // 'teacher' | 'student'
let library = null;      // [{id, name, key?, songs}]
let libraryKey = null;   // для какого ключа загружена библиотека
let openEditor = null;   // песня, у которой открыт редактор (folder + key)
let teacherArchive = false;
let ownId = null;
let ownIds = [];
let displayedHash=location.hash;
const isAccountIdentity=key=>typeof key==='string'&&key.startsWith('@account:');
const copiedLinkUrls=new Set();let copiedLinkScope=null;
function syncCopiedLinkScope(){
  const route=parseRoute(location.hash),target=route?.folder;
  const folder=target?(library?.find(space=>space.id===target||space.alias===target||space.aliases?.includes(target))?.id||target):role==='student'?ownId||'home':'home';
  const scope=`${libraryKey||''}|${folder}`;
  if(copiedLinkScope!==scope){copiedLinkUrls.clear();copiedLinkScope=scope;document.querySelectorAll('.copy-link-button.is-copied').forEach(button=>{button.classList.remove('is-copied');if(button.dataset.copyOriginal)button.textContent=button.dataset.copyOriginal;});}
}
window.addEventListener('hashchange',syncCopiedLinkScope);
document.addEventListener('songs:identity-change',()=>{copiedLinkUrls.clear();copiedLinkScope=null;});
const homePath=()=>isAccountIdentity(libraryKey)?'#/account':libraryKey?`#/${role==='teacher'?'t':'s'}/${libraryKey}`:'#';
function bootstrapTeacherKey(value){
  try{if(value!==undefined){if(value)sessionStorage.setItem('songs:bootstrap-teacher-key',value);else sessionStorage.removeItem('songs:bootstrap-teacher-key');}return sessionStorage.getItem('songs:bootstrap-teacher-key');}catch{return null;}
}
function accountReturnTarget(value){
  try{if(value!==undefined){if(value&&parseRoute(value)?.mode==='a'&&!['login','settings','access'].includes(parseRoute(value).view))sessionStorage.setItem('songs:account-return',value);else sessionStorage.removeItem('songs:account-return');}return sessionStorage.getItem('songs:account-return');}catch{return null;}
}

// ---------- Маленький помощник для создания элементов ----------
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(c));
  }
  if(tag==='button'&&/Скопировать (?:ссылк|приглашен)/i.test(el.textContent)){el.classList.add('copy-link-button');syncCopiedLinkScope();if(copiedLinkUrls.has(el.dataset.copyUrl)){el.dataset.copyOriginal=el.textContent;el.classList.add('is-copied');el.textContent='Скопировано ✓';}}
  return el;
}
const accountViews=createAccountViews({h,copyText,getSpaces:()=>library||[],callApi:async(action,params={})=>{
  setAccountCsrf(accountState().csrfToken);return call(action,params);
},onAuthenticated:async()=>{
  setAccountCsrf(accountState().csrfToken);
  if(accountState().mfaRequired){main.replaceChildren(accountViews.mfa());updatePersonalControls();return;}
  ++libraryRequest;library=null;
  if(accountState().user?.role==='teacher')bootstrapTeacherKey(null);
  const pending=accountReturnTarget();accountReturnTarget(null);
  const destination=pending||(bootstrapTeacherKey()?'#/account/settings':'#/account');
  if(location.hash===destination)await route(true);else location.hash=destination;
},onLogout:async()=>{
  acceptAccountSession({authenticated:false});setAccountCsrf('');
  ++libraryRequest;++routeRequest;setKey('');library=null;libraryKey=null;role=null;ownId=null;ownIds=[];
  player.stop();standalone.setVisible(false);document.dispatchEvent(new Event('songs:identity-change'));
  if(location.hash==='#/login')await route();else location.hash='#/login';
}});

const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many;
  return `${n} ${w}`;
};

const isNew = iso => iso && iso >= NEW_SINCE && (Date.now() - new Date(iso)) < NEW_DAYS * 864e5;
const extOf = name => (name.match(/\.[^.]+$/) || ['.mp3'])[0].toLowerCase();
const canEditLyrics = student => role === 'teacher' || (role === 'student' && library?.some(space => space.id === student.id));

async function downloadVariant(student, variant, button) {
  if (button.disabled) return;
  button.disabled = true;
  const identity=libraryKey;
  try {
    const url = await fileUrl(student.id, variant.file.name);
    const response = await fetch(url);
    if (!response.ok) throw new Error('Не удалось скачать запись. Обновите страницу и попробуйте ещё раз.');
    const bytes=await response.blob();if(identity!==libraryKey)return;
    const objectUrl = URL.createObjectURL(bytes);
    const link = h('a', {href: objectUrl, download: `${parseFileName(variant.file.name).title} — ${student.name} — ${variantName(variant)} — Сад звука${extOf(variant.file.name)}`.replace(/[\\/:*?"<>|]/g, '_'), hidden: true});
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  } catch (error) { toast(error.message || 'Запись не скачалась.', 'error'); }
  finally { button.disabled = false; }
}


const uiIcon = (name) => {
  const paths={edit:'m16 3 5 5M4 20l5-1L21 7l-5-5L4 14v6Z',info:'M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM12 11v6M12 7h.01',lyrics:'M3 5h10M8 5v12M15 6h6M15 11h6M3 21h18M15 16h6',tools:'M3 6h5m4 0h9M3 18h9m4 0h5M8 3v6M16 15v6M3 12h12m4 0h2M15 9v6',user:'M4 21v-2a8 8 0 0 1 16 0v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',gear:'M9 3h6l.5 2.2 1.8 1 2.2-.7 3 5.2-1.7 1.5v2.1l1.7 1.5-3 5.2-2.2-.7-1.8 1L15 23H9l-.5-2.2-1.8-1-2.2.7-3-5.2 1.7-1.5v-2.1L1.5 10.2l3-5.2 2.2.7 1.8-1L9 3ZM15.5 13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z',search:'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',up:'m6 14 6-6 6 6',down:'m6 10 6 6 6-6'};
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',paths[name]||paths.tools);svg.append(path);return svg;
};
let activeContextPanel=null;
function closeContextPanel(){activeContextPanel?.close();}
function contextPanel(anchor,label,content,{onPlacement,onClose}={}){
  closeContextPanel();
  const box=h('section',{class:'context-panel',role:'dialog','aria-label':label},h('div',{class:'context-panel-head'},h('strong',{},label),h('button',{type:'button',class:'context-close',title:'Закрыть панель','aria-label':'Закрыть панель',onclick:()=>close()},'×')),content);
  let done=false;
  const position=()=>{
    if(!anchor.isConnected)return close();
    const f=Number(document.documentElement.dataset.interfaceScale||100)/100,r=anchor.getBoundingClientRect();
    box.style.width=Math.min(350,(innerWidth-24)/f)+'px';
    box.style.maxHeight=Math.max(180,(innerHeight-90)/f)+'px';
    const b=box.getBoundingClientRect(), below=r.bottom+8, downward=below+b.height<innerHeight-12,top=downward?below:Math.max(12,r.top-b.height-8);
    box.style.left=Math.max(12,Math.min(r.right-b.width,innerWidth-b.width-12))/f+'px';box.style.top=top/f+'px';
    box.dataset.placement=downward?'below':'above';onPlacement?.(box.dataset.placement);
  };
  const outside=e=>{if(!box.contains(e.target)&&!anchor.contains(e.target))close(false);};
  const key=e=>{if(e.key==='Escape'){e.preventDefault();close();}};
  function close(focus=true){if(done)return;done=true;box.remove();document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',key);document.removeEventListener('songs:identity-change',close);window.removeEventListener('resize',position);window.removeEventListener('scroll',position,true);if(activeContextPanel?.box===box)activeContextPanel=null;if(focus&&anchor.isConnected)anchor.focus();anchor.setAttribute('aria-expanded','false');onClose?.();}
  document.body.append(box);position();anchor.setAttribute('aria-expanded','true');
  document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',key);document.addEventListener('songs:identity-change',close,{once:true});window.addEventListener('resize',position);window.addEventListener('scroll',position,true);
  activeContextPanel={box,close};box.querySelector('button')?.focus();return {box,close,position};
}
function makeCardClickable(card,href){
  card.classList.add('clickable-space');card.tabIndex=0;card.setAttribute('role','group');
  card.addEventListener('click',event=>{if(event.target.closest('a,button,input,select,summary'))return;location.hash=href;});
  card.addEventListener('keydown',event=>{if(event.target===card&&['Enter',' '].includes(event.key)){event.preventDefault();location.hash=href;}});return card;
}

const analysisJobs = new Map();
const analysisDurations=new Map();
const durationKey=(student,variant)=>JSON.stringify([student.id,variant.file.name,variant.file.modified,variant.file.size]);
let analysisQueue=Promise.resolve();
document.addEventListener('songs:identity-change',()=>{analysisJobs.clear();analysisDurations.clear();closeContextPanel();});
function trackAnalysis(student, variant) {
  const identity=libraryKey, key=JSON.stringify([student.id,variant.file.name,variant.file.modified,variant.file.size]);
  if(!analysisJobs.has(key)) {
    const job=analysisQueue.catch(()=>{}).then(()=>{
      if(identity!==libraryKey)throw new DOMException('Вход изменился','AbortError');
      return call('waveform',{folder:student.id,name:variant.file.name}).then(result=>{if(identity===libraryKey&&Number.isFinite(result.duration)&&result.duration>0){analysisDurations.set(durationKey(student,variant),result.duration);document.dispatchEvent(new Event('songs:track-analysis'));}return result;});
    });
    analysisQueue=job;analysisJobs.set(key,job);
    job.catch(()=>{if(analysisJobs.get(key)===job)analysisJobs.delete(key);});
  }
  return analysisJobs.get(key);
}
function trackDetails(song, student, variant, automatic=false) {
  const label=h('span',{},trackDescription(song,variant.file.name));
  const run=h('button',{class:'btn small ghost',type:'button',onclick:load},'Определить тональность');
  const version=song.meta?.audioVersions?.[variant.file.name];
  const box=h('div',{class:'track-analysis'},label,h('span',{class:'muted small'},`Скорость версии: ${version?.speed||1}× · Таймкоды: ${timingsForTrack(song,variant.file.name)?'есть':'ещё не проставлены'}`),run);
  let analysis=null;
  async function load(){
    if(run.disabled)return;run.disabled=true;run.textContent='Анализ…';const identity=libraryKey;
    try{
      const result=await trackAnalysis(student,variant);
      if(identity!==libraryKey||!box.isConnected)return;
      analysis=result;label.textContent=trackDescription(song,variant.file.name,result);run.hidden=true;
    }catch(error){if(identity===libraryKey){run.textContent='Повторить анализ';label.textContent=trackDescription(song,variant.file.name)+' · анализ пока недоступен';}}
    finally{run.disabled=false;}
  }
  if(role==='teacher')box.append(h('button',{class:'btn small ghost',type:'button','aria-label':`Уточнить тональность: ${variantName(variant)}`,onclick:()=>{
    const current=song.meta?.tonality?.[variant.file.name]??analysis?.musicalKey??analysis?.tonality;
    const tonic=h('select',{class:'field','aria-label':'Тоника'},NOTE_NAMES.map((name,index)=>h('option',{value:index,selected:current?.tonic===index},name)));
    const mode=h('select',{class:'field','aria-label':'Лад'},h('option',{value:'major',selected:current?.mode!=='minor'},'Мажор'),h('option',{value:'minor',selected:current?.mode==='minor'},'Минор'));
    const status=h('p',{class:'muted small',role:'status'});const identity=libraryKey;
    const save=async value=>{
      try{await saveMeta(student.id,song.key,{patch:{tonality:{[variant.file.name]:value}}});if(identity!==libraryKey)return;dialog.close();await route(true,true);}
      catch(error){status.textContent=error.message;}
    };
    const dialog=h('dialog',{class:'archive-dialog'},h('h2',{},'Тональность записи'),tonic,mode,status,h('div',{class:'audio-tool-actions'},
      h('button',{class:'btn ghost',onclick:()=>dialog.close()},'Отмена'),
      h('button',{class:'btn small',onclick:()=>save(null)},'Использовать авто'),
      h('button',{class:'btn primary',onclick:()=>save({tonic:Number(tonic.value),mode:mode.value})},'Сохранить')));
    const close=()=>{dialog.close();dialog.remove();document.removeEventListener('songs:identity-change',close);};
    dialog.addEventListener('close',close,{once:true});document.addEventListener('songs:identity-change',close,{once:true});document.body.append(dialog);dialog.showModal();
  }},'Уточнить'));
  const trigger=h('button',{class:'track-info-button',type:'button',title:`Сведения: ${variantName(variant)}`,'aria-label':`Сведения: ${variantName(variant)}`,'aria-expanded':'false',onclick:()=>contextPanel(trigger,`Сведения · ${variantName(variant)}`,box)},uiIcon('gear'));
  return trigger;
}

function localGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem(k, v); } catch { /* приватный режим */ } }
function savedPersonalAccounts() {
  try { return rememberPersonalAccount(JSON.parse(localGet('songs:personal-accounts') || '[]'), null); }
  catch { return []; }
}
function pendingGroup() {
  try { const value = JSON.parse(sessionStorage.getItem('songs:pending-group') || 'null');
    return value && typeof value.folder === 'string' ? value : null;
  } catch { return null; }
}
function saveGroupTarget(value) {
  try { if (value) sessionStorage.setItem('songs:pending-group', JSON.stringify(value));
    else sessionStorage.removeItem('songs:pending-group'); } catch { /* Private mode. */ }
}
function personalLinkPrompt() {
  const input = h('input', {type:'url', placeholder:'Ваша личная ссылка', 'aria-label':'Личная ссылка'});
  showState(h('h2', {}, 'Вход в общее пространство'),
    h('p', {}, 'Откройте свою личную ссылку, которую дал преподаватель. Затем вернёмся в эту группу.'),
    input, h('button', {class:'btn primary', onclick:()=> {
      try { const url=new URL(input.value.trim()); const parsed=parseRoute(url.hash);
        const trusted=url.origin===location.origin || (url.protocol==='https:' && !url.username && !url.password && (!url.port || url.port==='443') && (['sadzvuka.ru','www.sadzvuka.ru','135.106.183.211'].includes(url.hostname) && ['','/'].includes(url.pathname) || url.hostname==='ekaterinasutova11-source.github.io' && ['/songs','/songs/'].includes(url.pathname)));
        if(!trusted || parsed?.mode!=='s') throw new Error();
        location.hash=url.hash;
      } catch { toast('Вставьте личную ссылку на этот сайт целиком.', 'error'); }
    }}, 'Открыть личную ссылку'),
    ...savedPersonalAccounts().map(account=>h('a',{class:'btn',href:`#/s/${account.key}`},account.name)),
    h('button',{class:'btn',onclick:()=>{saveGroupTarget(null);location.hash='';}},'Отмена'));
}
function forgetPersonalAccess() {
  localSet('songs:personal-accounts','[]');saveGroupTarget(null);
  ++routeRequest;++libraryRequest;
  setKey('');library=null;libraryKey=null;role=null;ownId=null;openEditor=null;
  player.stop();standalone.setVisible(false);document.dispatchEvent(new Event('songs:identity-change'));
  history.replaceState(null,'',location.pathname+location.search);renderLanding();updatePersonalControls();
}
function updatePersonalControls() {
  updateBack();
  let controls=document.querySelector('.personal-access-controls');
  if(!controls){controls=h('div',{class:'personal-access-controls'});document.querySelector('.studio-tools')?.append(controls);}
  controls.replaceChildren();
  const accountHref=role==='teacher'&&!isAccountIdentity(libraryKey)?`#/t/${libraryKey}/account`:accountState().authenticated?'#/account/settings':'#/login';
  const details=h('details',{class:'personal-access-menu'}),menu=h('nav',{class:'account-dropdown','aria-label':'Аккаунт и входы'});
  const link=(href,label)=>h('a',{href,onclick:()=>{if(role==='teacher'&&!isAccountIdentity(libraryKey))bootstrapTeacherKey(libraryKey);details.open=false;}},label);
  details.append(h('summary',{class:'account-menu-trigger',title:'Аккаунт и входы','aria-label':'Аккаунт и входы'},uiIcon('user')));
  if(libraryKey)menu.append(link(homePath(),'Мои пространства'));
  menu.append(link(accountHref,accountState().authenticated?'Мой аккаунт':'Войти в аккаунт'));
  if(role==='teacher')menu.append(link(isAccountIdentity(libraryKey)?'#/account/access':`#/t/${libraryKey}/accounts`,'Пользователи и доступ'));
  if(!accountState().authenticated){for(const account of savedPersonalAccounts())menu.append(link(`#/s/${account.key}`,account.name));menu.append(h('button',{type:'button',onclick:()=>{details.open=false;personalLinkPrompt();}},'Другая личная ссылка'));}
  if(libraryKey||accountState().authenticated)menu.append(h('button',{type:'button',onclick:async()=>{details.open=false;try{if(accountState().authenticated){await accountRequest('logout',{});acceptAccountSession({authenticated:false});setAccountCsrf('');}forgetPersonalAccess();}catch(error){toast(error.message,'error');}}},'Выйти'));
  details.append(menu);controls.append(details);
}

function beatMaskControls(metro, storageKey) {
  try { metro.setBeatMask(JSON.parse(localGet(storageKey))); } catch { metro.setBeatMask([true, true, true, true]); }
  const buttons = h('div', {class: 'beat-buttons', role: 'group', 'aria-label': 'Звучащие доли'});
  const count = h('select', {class: 'beat-count', 'aria-label': 'Долей в цикле', onchange: () => {
    metro.setBeatMask(Array.from({length: Number(count.value)}, (_, index) => metro.beatMask[index] ?? true));
    localSet(storageKey, JSON.stringify(metro.beatMask)); draw();
  }}, Array.from({length: 12}, (_, index) => h('option', {value: index + 1}, String(index + 1))));
  function draw() {
    count.value = String(metro.beatMask.length);
    buttons.replaceChildren(...metro.beatMask.map((audible, index) => h('button', {
      type: 'button', class: 'beat-toggle', 'aria-label': `Доля ${index + 1}: ${audible ? 'звук включён' : 'тишина'}`,
      'aria-pressed': String(audible), onclick: () => {
        const mask = [...metro.beatMask]; mask[index] = !mask[index]; metro.setBeatMask(mask);
        localSet(storageKey, JSON.stringify(mask)); draw();
      },
    }, String(index + 1))));
  }
  draw();
  return {el: h('div', {class: 'beat-mask'}, h('label', {}, 'Доли ', count), buttons),
    pulse(slot) { buttons.querySelectorAll('button').forEach((button, index) => button.classList.toggle('beat-current', index === slot)); }};
}
// Accessing localStorage itself may be forbidden by the browser.
let scaleStorage;
try { scaleStorage = localStorage; } catch { scaleStorage = null; }
const scaleSelect = document.querySelector('.interface-scale');
if (scaleSelect) {
  const value = applyScale(document.documentElement, scaleStorage, readScale(scaleStorage));
  scaleSelect.value = String(value);
  scaleSelect.addEventListener('change', () => {
    scaleSelect.value = String(applyScale(document.documentElement, scaleStorage, scaleSelect.value));
    window.dispatchEvent(new Event('resize'));
  });
}
const lyricFonts = {modern: 'Manrope · современный', garden: 'Cormorant · изящный', book: 'Georgia · книжный', clear: 'Arial · чёткий', spacious: 'Verdana · просторный', times: 'Times · классический', mono: 'Моноширинный', rounded: 'Округлый системный'};
const selectedLyricFont = () => Object.hasOwn(lyricFonts, localGet('songs:lyrics-font')) ? localGet('songs:lyrics-font') : 'modern';
document.documentElement.dataset.lyricsFont = selectedLyricFont();
document.addEventListener('change', event => {
  if (!event.target.matches('.lyrics-font') || !Object.hasOwn(lyricFonts, event.target.value)) return;
  const font = event.target.value;
  document.documentElement.dataset.lyricsFont = font; localSet('songs:lyrics-font', font);
  document.querySelectorAll('.lyrics-font').forEach(select => {select.value = font;});
  if(libraryKey) call('setPreferences',{readingFont:font}).catch(error=>toast('Шрифт изменён здесь; синхронизация не удалась: '+error.message,'error'));
});

// ---------- Уведомления ----------
const toastBox = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
document.body.append(toastBox);
const reserveNotice = h('aside', {class: 'reserve-notice', role: 'status', hidden: true});
document.body.prepend(reserveNotice);
function toast(text, kind = '') {
  const t = h('div', { class: `toast ${kind}` }, text);
  toastBox.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 6000 : 3000);
}

// Выполнить изменение, показать ошибку, перечитать библиотеку и перерисовать.
async function mutate(fn, okText) {
  try {
    document.body.classList.add('saving');
    await fn();
    if (okText) toast(okText);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    document.body.classList.remove('saving');
  }
  const y = scrollY;
  await route(true, true);
  scrollTo(0, y);
}

// ---------- Загрузка ----------
// Импульс, заметки, перевод и темп лежат в отдельном файле папки — приклеиваем их к песням.
function withMeta(songs, meta = {}) {
  for (const song of songs) song.meta = meta[song.key] || {};
  return songs;
}

// Запись этих данных — по одной за раз, чтобы правки не затёрли друг друга.
let metaQueue = Promise.resolve();
let libraryRequest = 0, routeRequest = 0;
function saveMeta(folder, song, extra) {
  const job = metaQueue.then(() => call('saveMeta', { folder, song, ...extra }));
  metaQueue = job.catch(() => {});
  return job;
}
async function ensureLibrary(key, force) {
  const request = ++libraryRequest;
  if (library && libraryKey === key && !force) {setKey(isAccountIdentity(key)?'':key); return;}
  if (libraryKey && libraryKey !== key) {player.stop(); document.dispatchEvent(new Event('songs:identity-change'));}
  setKey(isAccountIdentity(key)?'':key);
  const data = await call('library', {includeSpaces: true});
  if (request !== libraryRequest) return;
  reserveNotice.hidden = !data.reserve && !data.students.some(s => s.metadataUnavailable);
  if (data.reserve) {
    const date = data.reserve.capturedAt ? new Date(data.reserve.capturedAt).toLocaleDateString('ru-RU') : '';
    reserveNotice.textContent = `Открыта резервная копия${date ? ' от ' + date : ''}. Можно слушать песни и заниматься. Изменения временно недоступны.`;
    if (data.students.some(s => s.metadataUnavailable)) reserveNotice.textContent += ' Прежние переводы, заметки и настройки одной из страниц ещё предстоит восстановить.';
  } else if (data.students.some(s => s.metadataUnavailable)) {
    reserveNotice.textContent = 'Песни доступны. Яндекс временно не отдал переводы и заметки одной из страниц. Обновите страницу позже; прежние данные сохранены на диске.';
  }
  if(data.preferences?.readingFont && Object.hasOwn(lyricFonts,data.preferences.readingFont)) {
    localSet('songs:lyrics-font',data.preferences.readingFont);document.documentElement.dataset.lyricsFont=data.preferences.readingFont;
  }
  role = data.role;
  ownIds=Array.isArray(data.ownIds)?data.ownIds:[data.ownId].filter(Boolean);
  ownId = data.ownId || ownIds[0] || (role === 'student' ? data.students.find(s=>s.kind==='individual')?.id : null);
  libraryKey = key;
  library = data.students
    .map(d => ({ id: d.id, name: d.name, key: d.key, alias:d.alias, aliases:d.aliases || [], kind: d.kind || 'individual', members: d.members || [], accountParticipants:d.accountParticipants||[], archivedAt: d.archivedAt || null, songOrder:d.songOrder||[], songs: withMeta(groupSongs(d.files), d.meta) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  player.restrictTo(library);
  const own = library.find(space=>space.id===ownId && space.kind==='individual');
  if(role==='student' && own&&!isAccountIdentity(key)) localSet('songs:personal-accounts', JSON.stringify(
    rememberPersonalAccount(savedPersonalAccounts(), {key,ownId:own.id,name:own.name})));

}

function showState(...children) {
  main.replaceChildren(h('div', { class: 'state' }, ...children));
}

// ---------- Маршруты ----------
// #/t/<ключ>               — преподаватель, все ученики
// #/t/<ключ>/s/<папка>     — преподаватель на страничке ученика
// #/s/<ключ>               — ученик
async function route(force = false, quiet = false) {
  const request = ++routeRequest;
  displayedHash=location.hash;
  updatePersonalControls();
  const hash = location.hash.replace(/^#\/?/, '');
  let m = parseRoute(location.hash);
  try{await loadAccountSession();setAccountCsrf(accountState().csrfToken);}catch(error){
    if(request!==routeRequest)return;
    return showState(h('p',{},'Не удалось проверить вход.'),h('p',{class:'muted'},error.message),h('button',{class:'btn',onclick:()=>route(true)},'Повторить'));
  }
  if(request!==routeRequest)return;
  if(!hash&&accountState().authenticated){
    const pending=accountReturnTarget(),bootstrap=bootstrapTeacherKey()&&accountState().user?.role!=='teacher';
    if(pending||bootstrap){accountReturnTarget(null);location.replace(pending||'#/account/settings');return;}
    m={mode:'a',key:null,folder:null,song:null};
  }
  if(m?.mode==='a'||m?.view==='account'||m?.view==='accounts')return routeAccount(m,force,request);
  if (!m) { reserveNotice.hidden = true; standalone.setVisible(false); return hash ? renderOldLink() : renderLanding(); }
  const {mode, key, folder, song} = m;
  if (libraryKey !== key) standalone.setVisible(false);
  if (!quiet || !library) showState(h('div', { class: 'spinner' }), 'Загружаю песни…');
  try {
    await ensureLibrary(key, force);
    if (request !== routeRequest) return;
  } catch (e) {
    if (request !== routeRequest) return;
    if (e.code === 'PERSONAL_ACCESS_REQUIRED' && e.spaceId) {
      const target={folder:e.spaceId,song};saveGroupTarget(target);
      for (const account of savedPersonalAccounts()) {
        if (request !== routeRequest) return;
        try { await ensureLibrary(account.key,true); } catch { continue; }
        if(request !== routeRequest) return;
        if(role==='student' && library?.some(space=>space.id===target.folder)) {
          saveGroupTarget(null);
          location.replace(song ? songPath('student',account.key,target.folder,song,ownId)
            : studentPath('student',account.key,target.folder,ownId)); return;
        }
      }
      setKey(''); library=null;libraryKey=null;role=null;ownId=null;
      standalone.setVisible(false);player.stop();document.dispatchEvent(new Event('songs:identity-change'));
      return personalLinkPrompt();
    }
    if (e.status === 403) { standalone.setVisible(false); player.stop(); document.dispatchEvent(new Event('songs:identity-change')); }
    return showState(
      h('p', {}, e.status === 403 ? 'Эта ссылка не работает.' : 'Не получилось загрузить песни.'),
      h('p', { class: 'muted' }, e.message),
      e.status === 403 ? null : h('button', { class: 'btn', onclick: () => route(true) }, 'Попробовать снова'));
  }
  const target=pendingGroup();
  if(target && role==='student') {
    if(library.some(space=>space.id===target.folder)) {
      saveGroupTarget(null);
      location.replace(target.song ? songPath('student',key,target.folder,target.song,ownId)
        : studentPath('student',key,target.folder,ownId));return;
    }
    return personalLinkPrompt();
  }
  updatePersonalControls();
  standalone.setVisible(role === 'teacher'||role === 'student');
  if (role === 'student' || mode === 's') {
    const space = selectStudentSpace(library, ownId || library[0]?.id, folder);
    if (!space) {
      if (!force) return route(true, quiet);
      return showState(h('p', {}, 'Это пространство недоступно по вашей личной ссылке.'),
        h('a', {class: 'btn', href: `#/s/${key}`}, 'К моим песням'));
    }
    return song ? renderSong(space, song) : renderStudent(space);
  }
  if (folder) {
    const s = selectStudentSpace(library,ownId,folder);
    if (s) return song ? renderSong(s, song) : renderStudent(s);
    if (!force) return route(true, quiet);   // может, ученика только что добавили
  }
  teacherArchive = !!m.archive;
  renderTeacher(key);
}

window.addEventListener('hashchange', () => {
  const target=location.hash;
  if(target!==displayedHash&&[...dirtyEditors].some(f=>f())){
    history.replaceState(null,'',location.pathname+location.search+displayedHash);
    if(document.querySelector('.leave-editor-dialog'))return;
    const dialog=h('dialog',{class:'archive-dialog leave-editor-dialog','aria-label':'Несохранённые изменения'},h('h2',{},'Выйти без сохранения?'),h('p',{},'Сохраните текст или подтвердите переход.'),h('div',{class:'student-actions'},
      h('button',{class:'btn ghost',autofocus:true,onclick:()=>dialog.close()},'Продолжить редактирование'),h('button',{class:'btn primary',onclick:()=>{dirtyEditors.clear();dialog.close();location.hash=target;}},'Выйти без сохранения')));
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();updateBack();return;
  }
  displayedHash=target;openEditor=null;route();window.scrollTo(0,0);
});

async function routeAccount(m,force,request){
  const legacyTeacher=m.mode==='t'&&m.key;
  if(legacyTeacher){
    try{await ensureLibrary(m.key,force);if(request!==routeRequest)return;if(role!=='teacher')throw new Error('Это не преподавательский вход');bootstrapTeacherKey(m.key);}
    catch(error){return showState(h('p',{},error.message));}
  }
  const session=accountState();
  reserveNotice.hidden=true;
  if(!session.authenticated){
    if(m.mode==='a')accountReturnTarget(location.hash);
    standalone.setVisible(false);main.replaceChildren(accountViews.login());updatePersonalControls();return;
  }
  if(session.mfaRequired){if(m.mode==='a')accountReturnTarget(location.hash);standalone.setVisible(false);main.replaceChildren(accountViews.mfa());updatePersonalControls();return;}
  const identity='@account:'+session.user.id;
  try{
    await ensureLibrary(identity,force);if(request!==routeRequest)return;
    updatePersonalControls();
    if(m.view==='settings'||m.view==='account'){main.replaceChildren(accountViews.profile({legacyTeacherKey:bootstrapTeacherKey()}));return;}
    if(m.view==='invite'){main.replaceChildren(accountViews.invitation(m.invitationCode));return;}
    if(m.view==='access'||m.view==='accounts'){
      if(role!=='teacher')return showState(h('p',{},'Управление доступом доступно преподавателю.'),h('a',{class:'btn',href:'#/account/settings'},'Мой аккаунт'));
      main.replaceChildren(accountViews.management());return;
    }
    standalone.setVisible(role === 'teacher'||role === 'student');
    if(m.folder){
      const space=selectStudentSpace(library,ownId,m.folder);
      if(!space)return showState(h('h2',{},'Нет доступа к пространству'),h('p',{class:'muted'},'Попросите преподавателя связать это пространство с вашим аккаунтом.'),h('a',{class:'btn',href:'#/account'},'Мои пространства'));
      return m.song?renderSong(space,m.song):renderStudent(space);
    }
    if(role==='teacher'){teacherArchive=!!m.archive;return renderTeacher(identity);}
    renderAccountHome();
  }catch(error){
    if(request!==routeRequest)return;
    if(error.code==='MFA_REQUIRED'){await loadAccountSession(true);setAccountCsrf(accountState().csrfToken);main.replaceChildren(accountViews.mfa());return;}
    if(error.status===401){acceptAccountSession({authenticated:false});setAccountCsrf('');player.stop();standalone.setVisible(false);main.replaceChildren(accountViews.login());updatePersonalControls();return;}
    showState(h('p',{},'Не получилось загрузить пространства.'),h('p',{class:'muted'},error.message),h('button',{class:'btn',onclick:()=>route(true)},'Повторить'));
  }
}
function renderAccountHome(){
  document.title='Мои пространства — Сад звука';
  main.replaceChildren(h('header',{class:'page-head'},h('div',{},h('p',{class:'eyebrow'},accountState().user.nickname),h('h1',{},'Мои пространства')),h('div',{class:'head-actions'},h('button',{class:'btn',onclick:()=>route(true)},'Обновить'))),
    library.length?h('div',{class:'students'},library.map(space=>makeCardClickable(h('article',{class:'student student-space-card'},h('a',{class:'student-name',href:studentPath(role,libraryKey,space.id,ownId,space.alias)},space.name),h('p',{class:'muted'},spaceKind(space)),null),studentPath(role,libraryKey,space.id,ownId,space.alias)))):
      h('section',{class:'account-card card'},h('h2',{},'Аккаунт создан'),h('p',{},'Преподаватель подтвердит доступ к вашим пространствам. Если у вас есть приглашение, откройте его под этим аккаунтом.'),h('button',{class:'btn',onclick:()=>route(true)},'Проверить доступ')));
}

function renderLanding() {
  document.title = 'Песни учеников';
  main.replaceChildren(h('div', { class: 'state landing' },
    h('div', { class: 'landing-mark', 'aria-hidden': 'true' }, '♪'),
    h('h1', {}, 'Песни учеников'),
    h('p', { class: 'muted' }, 'Войдите в аккаунт или откройте прежнюю личную ссылку преподавателя.'),h('a',{class:'btn primary',href:'#/login'},'Войти в аккаунт')));
}

function renderOldLink() {
  document.title = 'Песни учеников';
  showState(h('p', {}, 'Эта ссылка устарела.'),
    h('p', { class: 'muted' }, 'Сайт обновился — попросите у преподавателя новую личную ссылку.'));
}

// ---------- Страница преподавателя ----------
const studentLink = s => `${location.origin}${location.pathname}${studentPath('student',null,s.id,s.id,s.alias)}`;

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    const old = btn.textContent;
    btn.style.minWidth=btn.getBoundingClientRect().width/(Number(document.documentElement.dataset.interfaceScale||100)/100)+'px';
    btn.textContent = 'Скопировано ✓';
    if(/^https?:\/\//i.test(text)){syncCopiedLinkScope();btn.dataset.copyUrl=text;btn.dataset.copyOriginal||=old;copiedLinkUrls.add(text);btn.classList.add('copy-link-button','is-copied');}
    else setTimeout(() => { btn.textContent = old; }, 1800);
  } catch {
    prompt('Скопируйте ссылку:', text);
  }
}

function renderTeacher(key) {
  document.title = teacherArchive ? 'Архив учеников — Песни' : 'Все ученики — Песни';
  const active = library.filter(s => !s.archivedAt), archived = library.filter(s => s.archivedAt);
  const visible = teacherArchive ? archived : active;
  const results = h('div', { class: 'results' });
  const grid = h('div', { class: 'students' }, visible.length ? visible.map(s => studentCard(s, key)) :
    h('p', { class: 'muted' }, teacherArchive ? 'В архиве пока никого нет.' : 'Здесь пока нет учеников.'));

  const search = h('input', {
    type: 'search', class: 'search', placeholder: teacherArchive ? 'Ученики, пространства и песни в архиве…' : 'Ученики, пространства и песни…','aria-label':'Поиск учеников, пространств и песен',
    oninput: () => {
      const q = songKey(search.value);
      grid.hidden = !!q;
      if (!q) return results.replaceChildren();
      const matchedSpaces=visible.filter(space=>songKey(space.name).includes(q));
      const found = [];
      for (const s of visible) for (const song of s.songs)
        if (song.key.includes(q)) found.push({ s, song });
      results.replaceChildren(...[matchedSpaces.length&&h('div',{class:'students search-spaces'},matchedSpaces.map(space=>studentCard(space,key))),found.length&&h('div',{class:'songs song-index search-songs'},found.map(({s,song})=>songListItem(song,s,true))),!found.length&&!matchedSpaces.length&&h('p',{class:'muted'},'Ничего не нашлось.')].filter(Boolean));
    },
  });

  const addStudent = () => createStudentDialog();
  const searchBox=h('div',{class:'unified-search',hidden:true},search);
  const searchButton=h('button',{class:'btn search-toggle',type:'button',title:'Поиск учеников, пространств и песен','aria-label':'Поиск учеников, пространств и песен','aria-expanded':'false',onclick:()=>{searchBox.hidden=!searchBox.hidden;searchButton.setAttribute('aria-expanded',String(!searchBox.hidden));if(!searchBox.hidden)search.focus();else{search.value='';search.dispatchEvent(new Event('input'));}}},uiIcon('search'));

  const total = visible.reduce((n, s) => n + s.songs.length, 0);
  main.replaceChildren(
    h('header', { class: 'page-head' },
      h('div', {},
        h('p', { class: 'eyebrow' }, 'Страница преподавателя'),
        h('h1', {}, teacherArchive ? 'Архив учеников' : 'Мои ученики'),
        h('p', { class: 'page-phrase' }, 'Дать голосу свободу.'),
        h('p', { class: 'muted' }, `${plural(visible.length, 'страничка', 'странички', 'страничек')} · ${plural(total, 'песня', 'песни', 'песен')}`)),
      h('div', { class: 'head-actions' },
        searchButton,h('button', { class: 'btn primary', onclick: addStudent }, '+ Ученик'),
        h('button', { class: 'btn ghost', onclick: () => route(true) }, 'Обновить'))),
    h('nav', { class: 'archive-tabs', 'aria-label': 'Ученики и архив' },
      h('button', { class: 'btn ghost', 'aria-pressed': String(!teacherArchive), onclick: () => { location.hash = isAccountIdentity(key)?'#/account':`#/t/${key}`; } }, `Ученики (${active.length})`),
      h('button', { class: 'btn ghost', 'aria-pressed': String(teacherArchive), onclick: () => { location.hash = isAccountIdentity(key)?'#/account/archive':`#/t/${key}/archive`; } }, `Архив (${archived.length})`)),
    ...(teacherArchive ? [h('p', { class: 'archive-notice' }, 'Доступ учеников закрыт. Все песни, тексты и заметки сохранены. После восстановления прежняя ссылка снова заработает.')] : []),
    searchBox, results, grid,
    ...(!isAccountIdentity(key)?[h('p', { class: 'muted hint' }, 'Не показывайте прежнюю преподавательскую ссылку ученикам: её адрес открывает доступ ко всем песням.')]:[]));
}

function createStudentDialog() {
  if (document.querySelector('.create-student-dialog')) return;
  const name = h('input', {class: 'field', name: 'student-name', required: true, maxlength: 200,
    autocomplete: 'off', autofocus: true, 'aria-label': 'Имя ученика'});
  const status = h('p', {class: 'dialog-status', role: 'status', 'aria-live': 'polite'});
  const cancel = h('button', {class: 'btn ghost', type: 'button', onclick: () => dialog.close()}, 'Отмена');
  const submit = h('button', {class: 'btn primary', type: 'submit'}, 'Добавить ученика');
  let pending = false;
  const form = h('form', {onsubmit: async event => {
    event.preventDefault();
    if (pending) return;
    const value = name.value.trim();
    if (!value) { status.textContent = 'Напишите имя ученика.'; name.focus(); return; }
    pending = true; submit.disabled = true; cancel.disabled = true; name.disabled = true;
    status.textContent = 'Добавляю ученика…';
    try {
      await call('createStudent', {name: value});
      dialog.close();
      toast(`Добавлен: ${value}`);
      await route(true, true);
    } catch (error) { status.textContent = error.message || 'Не удалось добавить ученика. Попробуйте ещё раз.'; }
    finally { pending = false; submit.disabled = false; cancel.disabled = false; name.disabled = false; }
  }}, h('h2', {id: 'create-student-title'}, 'Новый ученик'),
  h('label', {class: 'dialog-field'}, 'Имя ученика', name), status,
  h('div', {class: 'student-actions'}, cancel, submit));
  const dialog = h('dialog', {class: 'archive-dialog create-student-dialog', 'aria-labelledby': 'create-student-title'}, form);
  dialog.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove(), {once: true});
  document.body.append(dialog); dialog.showModal();
}

function archiveStudent(student) {
  const dialog = h('dialog', { class: 'archive-dialog', 'aria-labelledby': 'archive-dialog-title' },
    h('h2', { id: 'archive-dialog-title' }, 'Отправить ученика в архив?'),
    h('p', {}, `Доступ для «${student.name}» закроется. Все песни, тексты и заметки сохранятся. Ученика можно будет вернуть с прежней ссылкой.`),
    h('div', { class: 'student-actions' },
      h('button', { class: 'btn ghost', autofocus: true, onclick: () => dialog.close() }, 'Отмена'),
      h('button', { class: 'btn primary', onclick: () => {
        dialog.close();
        mutate(async () => {
          await call('archiveStudent', { folder: student.id });
          teacherArchive = false;
          location.hash = homePath();
        }, 'Ученик в архиве. Материалы сохранены');
      } }, 'Отправить в архив')));
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog); dialog.showModal();
}

function restoreStudent(student) {
  return mutate(() => call('restoreStudent', { folder: student.id }), 'Ученик восстановлен. Прежняя ссылка снова работает');
}

function deleteArchivedSpace(space){
  if(role!=='teacher'||!space.archivedAt)return;
  const input=h('input',{class:'field',type:'text',autocomplete:'off','aria-label':'Название удаляемого пространства',placeholder:space.name});
  const status=h('p',{class:'muted small',role:'status'});
  const remove=h('button',{class:'btn danger',type:'button',disabled:true,onclick:async()=>{
    if(input.value!==space.name)return;remove.disabled=true;
    try{await call('deleteStudent',{folder:space.id,confirmName:input.value});dialog.close();await route(true,true);toast('Пространство убрано из архива');}
    catch(error){status.textContent=error.message;remove.disabled=input.value!==space.name;}
  }},'Удалить пространство');
  input.addEventListener('input',()=>remove.disabled=input.value!==space.name);
  const dialog=h('dialog',{class:'archive-dialog delete-space-dialog'},h('h2',{},'Удалить пространство?'),h('p',{},`«${space.name}» будет убрано из списка. Доступ по его ссылкам закроется. Материалы не очищаются физически.`),h('label',{class:'dialog-field'},'Для подтверждения введите название пространства:',input),status,h('div',{class:'student-actions'},h('button',{class:'btn ghost',type:'button',autofocus:true,onclick:()=>dialog.close()},'Отмена'),remove));
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();
}

function studentCard(s, key) {
  const copyBtn = h('button', { class: 'btn small','data-copy-url':studentLink(s), onclick: () => copyText(studentLink(s), copyBtn) }, 'Скопировать ссылку');
  const fresh = s.songs.filter(x => isNew(x.modified)).length;
  const href = studentPath('teacher',key,s.id,ownId,s.alias);
  return makeCardClickable(h('article', { class: 'student' },
    h('div', { class: 'student-mark', 'aria-hidden': 'true' }, s.name.split(/\s+/).filter(x => /^\p{L}/u.test(x)).slice(0, 2).map(x => x[0]).join('')),
    h('a', { class: 'student-name', href }, s.name),
    h('p', { class: 'muted' }, plural(s.songs.length, 'песня', 'песни', 'песен'),
      studentArchiveLabel(s),
      fresh && !s.archivedAt ? h('span', { class: 'badge' }, `новых: ${fresh}`) : null),
    h('div', { class: 'student-actions' },
      s.archivedAt ? null : copyBtn,
      h('button', { class: 'btn small', onclick: () => s.archivedAt ? restoreStudent(s) : archiveStudent(s) }, s.archivedAt ? 'Восстановить' : 'В архив'),
      s.archivedAt&&role==='teacher'&&h('button',{class:'btn small danger',onclick:()=>deleteArchivedSpace(s)},'Удалить пространство'))),href);
}

const studentArchiveLabel = s => s.archivedAt ? h('span', { class: 'badge' }, 'В архиве · доступ закрыт') : null;

const spaceKind = space => ({duet: 'Дуэт', ensemble: 'Ансамбль'}[space.kind] || 'Личные песни');

function spaceSwitcher(current) {
  if (role !== 'student') return null;
  return h('nav', {class: 'space-switcher', 'aria-label': 'Мои пространства'},
    h('p', {class: 'eyebrow'}, 'Мои пространства'),
    h('div', {class: 'space-links'}, library.map(space => h('a', {
      class: 'btn small', href: studentPath(role, libraryKey, space.id, ownId,space.alias),
      'aria-current': space.id === current.id ? 'page' : null,
    }, space.id === ownId && space.kind === 'individual' ? 'Мои песни' : space.name,
    h('span', {class: 'space-kind'}, spaceKind(space))))));
}

function manageMembers(space) {
  const checks = library.filter(s => s.kind === 'individual' && s.id !== space.id).map(student => {
    const input = h('input', {type: 'checkbox', value: student.id, checked: space.members.includes(student.id)});
    return {input, label: h('label', {class: 'space-member'}, input, student.name,
      student.archivedAt ? h('span', {class: 'muted small'}, 'в архиве') : null)};
  });
  const status = h('p', {class: 'muted', role: 'status'});
  const save = h('button', {class: 'btn primary', onclick: async () => {
    save.disabled = true;
    try {
      await call('setSpaceMembers', {folder: space.id, kind: space.kind,
        members: checks.filter(x => x.input.checked).map(x => x.input.value)});
      dialog.close();
      toast('Участники сохранены. Доступ — по их личным ссылкам');
      await route(true, true);
    } catch (error) { status.textContent = error.message; }
    finally { save.disabled = false; }
  }}, 'Сохранить');
  const dialog = h('dialog', {class: 'archive-dialog members-dialog', 'aria-labelledby': 'members-title'},
    h('h2', {id: 'members-title'}, `Участники: ${space.name}`),
    h('p', {}, 'Отметьте учеников, которым доступно это общее пространство. Их личные песни остаются доступны только им. Участники могут слушать и читать общие материалы.'),
    h('div', {class: 'space-members'}, checks.length ? checks.map(x => x.label) : h('p', {class: 'muted'}, 'Сначала добавьте личные страницы учеников.')),
    h('section',{class:'account-participants'},h('h3',{},'Участники по аккаунтам'),
      space.accountParticipants?.length?h('ul',{},space.accountParticipants.map(account=>h('li',{},h('strong',{},account.nickname||account.email),h('span',{class:'muted small'},account.nickname?account.email:'',account.direct?' · прямой доступ':' · через личное пространство')))):h('p',{class:'muted small'},'Привязанных аккаунтов пока нет.'),
      h('a',{class:'btn small',href:isAccountIdentity(libraryKey)?'#/account/access':`#/t/${libraryKey}/accounts`,onclick:()=>dialog.close()},'Изменить доступ аккаунтов')),
    status,
    h('div', {class: 'student-actions'}, h('button', {class: 'btn ghost', autofocus: true, onclick: () => dialog.close()}, 'Отмена'), save));
  dialog.addEventListener('close', () => dialog.remove(), {once: true});
  document.body.append(dialog); dialog.showModal();
}

// ---------- Страница ученика ----------
let sortMode = localGet('sort') || 'name';

function renderStudent(student) {
  document.title = `${student.name} — Песни`;
  const isTeacher = role === 'teacher';
  const editable = canEditSpace(role, ownId, student, ownIds);
  if(student.songOrder?.length&&!localGet('sort'))sortMode='manual';
  const list = h('div', { class: 'songs song-index', 'aria-label': 'Список песен' });
  const addBox = h('div', { class: 'add-song', hidden: true });

  const draw = () => {
    list.parentElement?.querySelector('.song-order-status')?.remove();delete list.dataset.orderAttached;
    const q = songKey(search.value);
    let songs = student.songs.filter(s => !q || s.key.includes(q));
    songs = [...songs].sort(sortMode === 'new'
      ? (a, b) => b.modified.localeCompare(a.modified)
      : (a, b) => a.title.localeCompare(b.title, 'ru'));
    list.replaceChildren(...(songs.length
      ? songs.map(s => songListItem(s, student))
      : [h('p', { class: 'muted' }, q ? 'Ничего не нашлось.' : 'Здесь пока нет песен.')]));
    if(!q&&sortMode==='manual')attachSongOrder(list,{identity:libraryKey,folder:student.id,initialOrder:student.songOrder??[]});
  };

  const search = h('input', { type: 'search', class: 'search', placeholder: 'Поиск по песням…', oninput: draw });
  const sort = h('select', {
    class: 'sort', 'aria-label': 'Сортировка',
    onchange: () => { sortMode = sort.value; localSet('sort', sortMode); draw(); },
  },
    h('option', { value: 'manual', selected: sortMode === 'manual' }, 'Мой порядок'),
    h('option', { value: 'name', selected: sortMode === 'name' }, 'По алфавиту'),
    h('option', { value: 'new', selected: sortMode === 'new' }, 'Сначала новые'));

  const addBtn = h('button', {
    class: 'btn primary', onclick: () => {
      addBox.hidden = !addBox.hidden;
      if (!addBox.hidden) { addBox.replaceChildren(addSongForm(student, () => { addBox.hidden = true; })); addBox.querySelector('input')?.focus(); }
    },
  }, '+ Песня');

  const teacherTools = isTeacher && h('div', { class: 'teacher-tools' },
    h('a', { class: 'btn ghost small', href: `${homePath()}${student.archivedAt ? '/archive' : ''}` }, student.archivedAt ? '← Архив учеников' : '← Все ученики'),
    student.archivedAt && h('button', { class: 'btn small primary', onclick: () => restoreStudent(student) }, 'Восстановить ученика'),
    student.kind !== 'individual' && h('button', {class: 'btn small', onclick: () => manageMembers(student)}, 'Участники'),
    (() => {
      const b = h('button', { class: 'btn small','data-copy-url':studentLink(student), onclick: () => copyText(studentLink(student), b) }, /ансамбль/i.test(student.name) ? 'Скопировать ссылку ансамбля' : 'Скопировать ссылку ученика');
      return b;
    })(),
    h('details', { class: 'more' },
      h('summary', { class: 'btn ghost small' }, 'Ещё…'),
      h('div', { class: 'more-menu' },
        h('button', {
          class: 'btn small', onclick: () => {
            const name = prompt('Новое имя:', student.name);
            if (name?.trim() && name.trim() !== student.name)
              mutate(() => call('renameStudent', { folder: student.id, newName: name }), 'Переименовано');
          },
        }, 'Переименовать'),
        h('button', {
          class: 'btn small', onclick: () => {
            if (confirm(`Сделать новую ссылку для «${student.name}»? Старая ссылка перестанет работать.`))
              mutate(() => call('resetLink', { folder: student.id }), 'Новая ссылка готова — скопируйте её');
          },
        }, 'Новая ссылка (старая перестанет работать)'),
        !student.archivedAt && h('button', { class: 'btn small', onclick: () => archiveStudent(student) }, 'Отправить в архив'))));

  main.replaceChildren(...[
    spaceSwitcher(student),
    teacherTools,
    isTeacher && student.archivedAt && h('p', { class: 'archive-notice' }, 'Ученик в архиве. Его доступ закрыт, все материалы сохранены.'),
    student.kind !== 'individual' && h('p', {class: 'muted ensemble-hint'}, isTeacher
      ? 'Общие песни доступны участникам через их личные ссылки. Состав можно изменить в «Участники».'
      : 'Текст, перевод и таймкоды редактируем вместе. Аудиозаписи добавляет преподаватель.'),
    h('header', { class: 'page-head' },
      h('div', {},
        h('p', { class: 'eyebrow' }, isTeacher ? 'Репертуар ученика' : 'Моя музыка'),
        h('h1', {}, student.name),
        h('p', { class: 'page-phrase' }, 'Можно звучать по-своему.'),
        h('p', { class: 'muted' }, plural(student.songs.length, 'песня', 'песни', 'песен'))),
      isTeacher && h('div', { class: 'head-actions' }, addBtn)),
    addBox,
    h('div', { class: 'toolbar' }, search, sort),
    list,
  ].filter(Boolean));
  draw();
}

// ---------- Карточка песни ----------
function songListItem(song, student, owner = false) {
  const href = songPath(role, libraryKey, student.id, song.key, ownId,student.alias);
  return makeCardClickable(h('article', {class: 'song song-index-item', 'aria-label': `Открыть песню: ${song.title}`, 'data-song-id': `${student.id}|${song.key}`, 'data-song-key':song.key},
    h('a', {class: 'song-index-content',href},
      h('span', {class: 'song-index-title'}, song.title),
      h('p', {class: 'muted'}, owner ? `${student.name} · ` : '',
        `${plural(song.variants.length, 'аудиозапись', 'аудиозаписи', 'аудиозаписей')}${song.lyrics ? ' · текст' : ''}${String(song.meta?.translation||'').trim()?' · перевод':''}`)),
    isNew(song.modified) ? h('span', {class: 'badge'}, 'новое') : null,
    h('span', {class: 'btn small song-index-open', 'aria-hidden': 'true'}, 'Открыть ›')),href);
}

function renderSong(student, key) {
  const song = student.songs.find(s => s.key === key);
  const back = h('a', {class: 'btn ghost small', href: studentPath(role, libraryKey, student.id, ownId,student.alias)}, '← Список песен');
  if (!song) return showState(h('p', {}, 'Песня переименована или больше недоступна.'), back);
  document.title = `${song.title} — ${student.name}`;
  main.replaceChildren(h('nav',{class:'song-breadcrumb','aria-label':'Путь к песне'},h('a',{href:homePath()},'Мои пространства'),h('span',{'aria-hidden':'true'},'›'),h('a',{href:back.href},student.name),h('span',{'aria-hidden':'true'},'›'),h('h1',{'aria-current':'page'},song.title)),songCard(song, student, {heading:'h1'}));
}

function songReading(song, student, {inPlayer = false} = {}) {
  const panel = h('section', { class: 'reading', hidden: true, 'aria-label': `Слова песни ${song.title}` });
  panel.append(h('label', {class: 'reading-appearance'}, 'Шрифт текста',
    h('select', {class: 'lyrics-font', 'aria-label': `Шрифт текста: ${song.title}`, value: selectedLyricFont()},
      Object.entries(lyricFonts).map(([value, name]) => h('option', {value, selected: value === selectedLyricFont()}, name)))));
  const panesRoot=h('div',{class:'reader-panes'});panel.append(panesRoot);
  const controls = h('div', { class: 'reading-modes', role: 'group', 'aria-label': `Текст и перевод: ${song.title}` });
  let mode = 'closed';
  const panes = {};
  let originalText = null, renderedTrack = undefined, disposeFollow = null;
  const followButton = h('button', {class:'btn small follow-current',hidden:true,type:'button'}, 'К текущей строке');
  function renderOriginal() {
    const selected = player.activeTrackFor(student,song);
    let binding=timingsForTrack(song,selected);
    const selectedVariant=song.variants.find(variant=>variant.file.name===selected);
    if(!binding&&selectedVariant?.kind==='plus'){
      const source=timingsForTrack(song);const sourceVariant=song.variants.find(variant=>variant.file.name===source?.track);
      if(sourceVariant){
        const a=analysisDurations.get(durationKey(student,sourceVariant)),b=analysisDurations.get(durationKey(student,selectedVariant));
        if(a!=null&&b!=null&&Math.abs(a-b)<=.1)binding={...source,track:selectedVariant.file.name,trackSize:selectedVariant.file.size,trackModified:selectedVariant.file.modified};
        else{if(a==null)trackAnalysis(student,sourceVariant).catch(()=>{});if(b==null)trackAnalysis(student,selectedVariant).catch(()=>{});}
      }
    }
    const stamp = JSON.stringify([selected,binding?.track,binding?.trackModified]);
    if (originalText == null || renderedTrack === stamp) return;
    renderedTrack = stamp;
    disposeFollow?.(); disposeFollow = null; followButton.hidden = true;
    const {body,box} = panes.original;
    box.querySelector('.timing-warning')?.remove();
    const timings = validateTimings(binding,song,originalText,{allowAnyTrack:true});
    if (!timings.valid) {
      body.innerHTML = renderLyrics(originalText);
      if (timings.reason) box.append(h('p',{class:'timing-warning muted small'},timings.reason));
      return;
    }
    const bindings = new Map(timings.lines.map(line=>[line.line,line.seconds])), rows = new Map();
    body.replaceChildren(...renderedLyricLines(originalText).map((html,line)=>{
      const seconds=bindings.get(line);
      const el=seconds==null?h('span',{class:'lyric-line lyric-row'}):h('button',{
        type:'button',class:'lyric-line lyric-row lyric-timed','data-time':compactTimecode(seconds),title:`Перейти к ${formatTimecode(seconds)}`,
        onclick:()=>player.seekVariant(song,timings.track,student,seconds),
      });
      el.innerHTML=html||'<br>';rows.set(line,el);return el;
    }));
    disposeFollow=attachLyricFollow({container:body,rows,lines:timings.lines,button:followButton,
      scrollRoot:inPlayer?panel.closest('.p-reading'):null,position:()=>player.positionFor(student,song,timings.track.file.name)});
  }
  const refreshReader=()=>{
    if(!panel.isConnected){document.removeEventListener('songs:playback',refreshReader);document.removeEventListener('songs:track-analysis',refreshReader);disposeFollow?.();return;}
    renderOriginal();
  };
  const addPane = (id, label, load) => {
    const body = h('div', { class: 'lyrics-text' });
    const box = h('div', { class: 'lyrics', hidden: true }, h('h3', { class: 'pane-title' }, label), body);
    let job = null;
    panes[id] = { box, body, async load() {
      if (!job) {
        body.textContent = 'Загружаю текст…';
        job = Promise.resolve().then(load).then(text => {
          text = text.replace(/^\uFEFF/, '');
          if (id !== 'original') { body.innerHTML=renderedLyricLines(text).map(html=>`<span class="lyric-line lyric-row">${html||'<br>'}</span>`).join(''); return; }
          originalText=text;renderOriginal();
          if(panel.isConnected){document.addEventListener('songs:playback',refreshReader);document.addEventListener('songs:track-analysis',refreshReader);}
        })
          .catch(e => { job = null; body.replaceChildren(h('p', {}, 'Не удалось загрузить текст.'), h('button', { class: 'btn small', onclick: () => panes[id].load() }, 'Повторить')); });
      }
      await job;
    } };
    panesRoot.append(box);
  };
  if (song.lyrics) addPane('original', song.meta.translation ? 'Оригинал' : 'Текст песни', () => fileText(student.id, song.lyrics.name));
  if (song.meta.translation) addPane('translation', 'Перевод', () => song.meta.translation);
  panel.append(followButton);
  const set = next => {
    mode = next; panel.hidden = next === 'closed'; panel.classList.toggle('two', next === 'both');
    for (const [id, pane] of Object.entries(panes)) {
      const visible = next === id || next === 'both'; pane.box.hidden = !visible;
      if (visible) pane.load();
    }
    controls.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === next)));
    if(next==='original'||next==='both')queueMicrotask(()=>disposeFollow?.resume?.());
  };
  const button = (id, label) => h('button', { class: 'reading-mode', 'data-mode': id, 'aria-pressed': 'false', onclick: () => set(!inPlayer && mode === id ? 'closed' : id) }, label);
  if (panes.original) controls.append(button('original', panes.translation ? 'Оригинал' : 'Текст песни'));
  if (panes.translation) controls.append(button('translation', 'Перевод'));
  if (panes.original && panes.translation) controls.append(button('both', 'Рядом'));
  if (!inPlayer && song.lyrics && canEditLyrics(student) && song.variants.some(v => v.kind === 'minus')) {
    controls.append(h('button', {class: 'reading-mode', onclick: () => timingDialog(song, student)}, 'Таймкоды'));
  }
  if (!inPlayer) panel.append(h('button', { class: 'link-btn collapse', onclick: () => set('closed') }, 'Свернуть текст'));
  return { panel, controls, set, getMode:()=>mode, modes:Object.keys(panes), open: () => set(panes.original ? 'original' : 'translation'), close: () => set('closed') };
}

async function timingDialog(song, student) {
  const identity=libraryKey;
  try {
    const text = (await fileText(student.id, song.lyrics.name)).replace(/^\uFEFF/, '');
    if(identity!==libraryKey)return;
    openTimingEditor({h, song, student, text, player, call, toast, onSaved:() => route(true,true)});
  } catch (error) { toast(error.message, 'error'); }
}

function variantHelp(v) {
  const slow = /медлен/i.test(v.label);
  return v.kind === 'minus' ? (slow ? 'Поёшь и разбираешь детали' : 'Поёшь самостоятельно')
    : v.kind === 'plus' ? (slow ? 'С вокалом · разбираешь детали' : 'С вокалом') : 'Слушаешь оригинал';
}

function songDocuments(song,student) {
  const box=h('section',{class:'song-documents','aria-label':'Документы песни'});
  for(const file of song.pdfs || []){
    const open=h('button',{class:'btn small',onclick:async()=>{
      const identity=libraryKey;
      open.disabled=true;
      try{
        const url=await fileUrl(student.id,file.name);
        if(identity!==libraryKey)return;
        const dialog=h('dialog',{class:'pdf-dialog'},h('div',{class:'pdf-heading'},h('strong',{},file.name),h('button',{class:'btn ghost',onclick:()=>dialog.close()},'Закрыть')),
          h('iframe',{src:url,title:`PDF: ${file.name}`}),h('p',{class:'muted small'},'Если просмотр не поддерживается устройством, скачайте PDF и откройте его в приложении для документов.'));
        const dispose=()=>{dialog.close();dialog.remove();document.removeEventListener('songs:identity-change',dispose);};
        dialog.addEventListener('close',dispose,{once:true});document.addEventListener('songs:identity-change',dispose,{once:true});document.body.append(dialog);dialog.showModal();
      }catch(error){toast(error.message,'error')}finally{open.disabled=false;}
    }},'▤ Читать PDF');
    const download=h('button',{class:'btn small ghost',onclick:async()=>{
      const identity=libraryKey;
      download.disabled=true;
      try{
        const response=await fetch(await fileUrl(student.id,file.name));if(!response.ok)throw new Error('Не удалось скачать PDF');
        const bytes=await response.blob();if(identity!==libraryKey)return;
        const object=URL.createObjectURL(bytes);const a=h('a',{href:object,download:`${song.title} — ${student.name}.pdf`.replace(/[\\/:*?"<>|]/g,'_')});a.click();setTimeout(()=>URL.revokeObjectURL(object),60000);
      }catch(error){toast(error.message,'error')}finally{download.disabled=false;}
    }},'↓ Скачать');
    const remove=role==='teacher'&&h('button',{class:'btn small ghost',type:'button',onclick:async()=>{
      if(!confirm(`Удалить PDF «${file.name}» из пространства?`))return;
      remove.disabled=true;
      try{await call('delete',{folder:student.id,name:file.name});await route(true,true);toast('PDF удалён');}
      catch(error){toast(error.message,'error');}finally{remove.disabled=false;}
    }},'Удалить PDF');
    box.append(h('div',{class:'document-row'},h('span',{},file.name),open,download,remove));
  }
  if(role==='teacher'){
    const picker=h('input',{type:'file',accept:'application/pdf,.pdf',hidden:true,onchange:async()=>{
      const file=picker.files[0];if(!file)return;
      if(!PDF_EXT.test(file.name))return toast('Выберите файл PDF','error');
      upload.disabled=true;
      try{
        const label=(song.pdfs?.length?file.name.replace(/\.pdf$/i,'').replace(/[()\\/:*?"<>|]/g,' ').trim().slice(0,45):'');
        const name=`${song.title}${label?` (${label})`:''}.pdf`;
        await uploadFile(student.id,name,file,value=>upload.textContent=`Загрузка ${Math.round(value*100)}%`);
        await route(true,true);toast('PDF добавлен');
      }catch(error){toast(error.message,'error')}finally{upload.disabled=false;upload.textContent='＋ PDF';picker.value='';}
    }});
    const upload=h('button',{class:'btn small ghost',onclick:()=>picker.click()},'＋ PDF');box.append(picker,upload);
  }
  box.hidden=!box.childElementCount;
  return box;
}

// «Импульс»: ученик вписывает 1–2 слова; преподаватель видит их у песни.
function impulseBlock(song, student) {
  const help='Одно существительное или словосочетание — максимум два слова. С каким ощущением ты поёшь?';
  const label=()=>{const button=h('button',{type:'button',class:'impulse-label','data-tooltip':help,'aria-label':'Что такое импульс?',onclick:()=>contextPanel(button,'Импульс',h('p',{},help))},'Импульс ',uiIcon('info'));return button;};
  const value = song.meta.impulse || '';
  if (role !== 'student' || !canEditSpace(role, ownId, student, ownIds)) {
    return h('div', { class: 'impulse' + (value ? '' : ' empty') },
      label(),
      h('span', { class: 'impulse-word' }, value || 'ученик ещё не вписал'));
  }
  const input = h('input', { class: 'field impulse-input', value, maxlength: 40, placeholder: '1–2 слова', 'aria-label': 'Импульс' });
  const save = async () => {
    const v = input.value.replace(/\s+/g, ' ').trim();
    if (v.split(' ').filter(Boolean).length > 2) return toast('Импульс — не больше двух слов', 'error');
    if (!v) return toast('Впишите одно-два слова', 'error');
    await mutate(() => saveMeta(student.id, song.key, { patch: { impulse: v } }), 'Импульс сохранён');
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
  if (value) {
    // Уже вписан: показываем слово, по нажатию можно поменять.
    const box = h('div', { class: 'impulse' },
      label(),
      h('button', { class: 'impulse-word as-btn', title: 'Изменить импульс', onclick: () => box.replaceWith(editBox) }, value));
    const editBox = h('div', { class: 'impulse editing' },
      label(), input,
      h('button', { class: 'btn small primary', onclick: save }, 'Сохранить'));
    return box;
  }
  return h('div', { class: 'impulse required' },
    label(), input,
    h('button', { class: 'btn small primary', onclick: save }, 'Сохранить'));
}

function songCard(song, student, { owner = false, heading = 'h2' } = {}) {
  const editorKey = `${student.id}|${song.key}`;

  const reader = songReading(song, student);
  const reading = reader.panel;

  // Редактор: пока он открыт, окна для чтения и ссылки скрыты.
  const editBox = h('div', { class: 'editor', hidden: true });
  const links = h('div', { class: 'song-links' }, reader.controls);
  const editButton=canEditLyrics(student)&&h('button',{class:'btn song-edit-button',type:'button',title:'Изменить песню','aria-label':'Изменить песню',onclick:()=>setEditing(true)},uiIcon('edit'),h('span',{},'Изменить'));
  function setEditing(on) {
    if (on && !canEditLyrics(student)) return;
    openEditor = on ? editorKey : null;
    editBox.hidden = !on;
    links.hidden = on;
    if (on) {
      reader.close();
      editBox.replaceChildren(canEditSpace(role, ownId, student, ownIds)
        ? songEditor(song, student, { onClose: () => setEditing(false) })
        : sharedLyricsEditor(song, student, () => setEditing(false)));
    } else {
      editBox.replaceChildren();
    }
  }

  const card = h('article', { class: 'song' + (role === 'student' && canEditSpace(role, ownId, student, ownIds) && !song.meta.impulse ? ' needs-impulse' : ''), 'data-song-id': `${student.id}|${song.key}` },
    h('div', { class: 'song-head' },
      heading!=='h1'&&h(heading, {}, song.title),song.meta.author&&h('p',{class:'song-author'},h('span',{},'Автор: '),song.meta.author),editButton,
      isNew(song.modified) ? h('span', { class: 'badge' }, 'новое') : null,
      owner ? h('span', { class: 'owner' }, student.name) : null),
    impulseBlock(song, student),
    song.variants.length
      ? h('div', { class: 'variants' }, song.variants.map(v => {
        const download = h('button', {class: 'variant-download btn small', title: `Скачать ${variantName(v)}`, 'aria-label': `Скачать ${variantName(v)}`,
          onclick: () => downloadVariant(student, v, download)}, '↓ Скачать');
        return h('div', {class: `variant-slot ${v.kind}`}, h('button', {
          class: `chip ${v.kind}`, 'data-id': `${student.id}|${v.file.name}`,
          onclick: () => player.play(song, v, student),
        }, h('span', { class: 'variant-label' }, variantName(v)), h('span', { class: 'variant-help' }, variantHelp(v)),
          confirmedTonality(song,v.file.name)&&h('span',{class:'variant-tonality'},tonalityLabel(confirmedTonality(song,v.file.name)))), download,trackDetails(song,student,v,heading==='h1'));
      }))
      : h('p', { class: 'muted' }, role === 'teacher' ? 'Нет аудио — добавьте вариант в «Изменить».' : 'Преподаватель ещё не добавил аудиозапись.'),
    songDocuments(song,student),
    song.meta.notes ? h('div', { class: 'notes' }, h('div', { class: 'pane-title' }, 'Заметки'), song.meta.notes) : null,
    links, reading, editBox);
  if (openEditor === editorKey) setEditing(true);else reader.open();
  return card;
}

function sharedLyricsEditor(song, student, onClose) {
  const author=h('input',{class:'field',value:song.meta.author||'',maxlength:200,'aria-label':'Автор',placeholder:'Имя автора'});
  const editor = lyricsEditorBox();
  const translation=lyricsEditorBox('Перевод песни…');translation.setValue(song.meta.translation || '');
  const originalTranslation=translation.getValue();
  let original = '', ready = !song.lyrics, pending = false;
  const status = h('p', {role: 'status', class: 'muted small'});
  if (song.lyrics) {
    editor.setLoading(true);
    fileText(student.id, song.lyrics.name).then(value => {
      editor.setValue(value); original = editor.getValue(); ready = true;
    }).catch(error => { status.textContent = error.message; }).finally(() => editor.setLoading(false));
  }
  const dirty = () => author.value.trim()!==(song.meta.author||'') || translation.getValue()!==originalTranslation || ready && editor.getValue()!==original;
  dirtyEditors.add(dirty);
  const close = () => { dirtyEditors.delete(dirty); onClose(); };
  const save = h('button', {class: 'btn primary', onclick: async () => {
    if (!ready || pending) return;
    pending = true; save.disabled = true; status.textContent = 'Сохраняю текст…';
    try {
      const textChanged=editor.getValue()!==original;
      const patch={};if(translation.getValue()!==originalTranslation)patch.translation=translation.getValue();if(author.value.trim()!==(song.meta.author||''))patch.author=author.value.trim();
      await call('editSong', {folder:student.id,song:song.key,
        ...(textChanged?{lyrics:{name:song.lyrics?.name || `${song.title}.txt`,text:editor.getValue(),expectedModified:song.lyrics?.modified ?? null}}:{}),
        ...(Object.keys(patch).length?{patch,expectedPatch:Object.fromEntries(Object.keys(patch).map(key=>[key,song.meta[key]||'']))}:{})});
      close(); await route(true, true); toast('Текст сохранён');
    } catch (error) { status.textContent = error.status === 409 ? 'Текст уже изменён на другом устройстве. Скопируйте свои правки и обновите страницу.' : error.message; }
    finally { pending = false; save.disabled = false; }
  }}, 'Сохранить текст');
  return h('div', {class: 'editor-inner'},h('label',{class:'dialog-field'},'Автор',author), h('h3', {}, 'Текст общей песни'), editor.el,h('h3',{},'Перевод'),translation.el, status,
    h('div', {class: 'editor-footer'}, h('button', {class: 'btn ghost', onclick: () => {
      if (pending) return;
      if (dirty() && !confirm('Закрыть без сохранения?')) return;
      close();
    }}, 'Отмена'), save));
}

// Все файлы песни (аудио + текст) — для копирования и удаления.
const songFiles = song => [...song.variants.map(v => v.file.name), ...(song.lyrics ? [song.lyrics.name] : []),...(song.pdfs || []).map(file=>file.name)];

// Открытые редакторы с несохранёнными правками — предупреждаем перед уходом со страницы.
const dirtyEditors = new Set();
window.addEventListener('beforeunload', e => {
  if ([...dirtyEditors].some(f => f())) { e.preventDefault(); e.returnValue = ''; }
});

const brandHome = document.querySelector('.studio-brand');
brandHome?.addEventListener('click', event => {
  event.preventDefault();
  const goHome = () => {
    dirtyEditors.clear(); openEditor = null;
    const destination = libraryKey?.startsWith('@account:') ? '#/account' : libraryKey ? `#/${role === 'teacher' ? 't' : 's'}/${libraryKey}` : '#';
    // Only navigation changes; the shared audio element keeps playing.
    if (location.hash === destination) { route(false, true); window.scrollTo(0, 0); }
    else location.hash = destination;
  };
  if (![...dirtyEditors].some(isDirty => isDirty())) return goHome();
  if (document.querySelector('.leave-editor-dialog')) return;
  const dialog = h('dialog', {class: 'archive-dialog leave-editor-dialog', 'aria-labelledby': 'leave-editor-title'},
    h('h2', {id: 'leave-editor-title'}, 'Выйти без сохранения?'),
    h('p', {}, 'В редакторе есть несохранённые изменения. Сначала сохраните их или подтвердите выход на главную.'),
    h('div', {class: 'student-actions'},
      h('button', {class: 'btn ghost', autofocus: true, onclick: () => dialog.close()}, 'Продолжить редактирование'),
      h('button', {class: 'btn primary', onclick: () => { dialog.close(); goHome(); }}, 'Выйти без сохранения')));
  dialog.addEventListener('close', () => dialog.remove(), {once: true});
  document.body.append(dialog); dialog.showModal();
});

const kindSelect = value => h('select', { class: 'field kind', 'aria-label': 'Тип' },
  h('option', { value: 'minus', selected: value === 'minus' }, 'Минус'),
  h('option', { value: 'plus', selected: value === 'plus' }, 'Плюс'),
  h('option', { value: 'orig', selected: value === 'orig' }, 'Оригинал'));

// Редактор текста с оформлением: жирный, курсив, подчёркнутый, маркер, цвета.
function lyricsEditorBox(placeholder = 'Вставьте сюда текст песни…') {
  const area = h('div', {
    class: 'field lyrics-edit', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true',
    'aria-label': placeholder, 'data-placeholder': placeholder,
  });
  // Вставляем только чистый текст — чтобы не тащить шрифты и размеры из Word и сайтов.
  area.addEventListener('paste', e => {
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
  });

  let selectionMenu;
  const cmd = (name, value) => {
    if (!selectionMenu.restore()) return;
    document.execCommand('styleWithCSS', false, name === 'hiliteColor');
    document.execCommand(name, false, value);
    selectionMenu.changed();
  };
  // mousedown + preventDefault — чтобы кнопка не снимала выделение с текста.
  const tool = (label, title, action, cls = '') => h('button', {
    type: 'button', class: `tool ${cls}`, title, 'aria-label': title,
    onpointerdown: e => e.preventDefault(),
    onmousedown: e => e.preventDefault(),
    onclick: e => { e.preventDefault(); action(); },
  }, label);

  const colorTools = (title, command, palette, initial) => {
    const picker = h('input', {type: 'color', value: initial, class: 'format-color-picker', 'aria-label': `${title}: выбрать цвет`,
      onchange: () => { value.value = picker.value; cmd(command, picker.value); }});
    const value = h('input', {type: 'text', class: 'format-color-value', value: initial,
      placeholder: '#1a2b3c или rgb(26,43,60)', 'aria-label': `${title}: HEX или RGB`, spellcheck: 'false'});
    const apply = () => {
      const hex = normalizeColor(value.value);
      if (!hex) { toast('Цвет: #1a2b3c или rgb(26, 43, 60). Числа RGB — от 0 до 255.', 'error'); return; }
      picker.value = hex; value.value = hex; cmd(command, hex);
    };
    value.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); apply(); } });
    const popup = h('dialog', {class: 'selection-palette', 'aria-label': title},
      h('div', {class: 'selection-palette-heading'}, h('strong', {}, title),
        tool('×', 'Закрыть палитру', () => popup.close())),
      h('fieldset', {class: 'format-color-group'}, h('legend', {hidden: true}, title),
      h('div', {class: 'format-color-presets'}, palette.map(color => tool(
        h('span', {class: 'format-swatch', 'data-ink': command === 'foreColor' ? color.hex : null, style: `background-color:${color.hex}`}), `${title}: ${color.name}`,
        () => { picker.value = color.hex; value.value = color.hex; cmd(command, color.hex); popup.close(); }))),
      h('details', {class: 'custom-color-options'}, h('summary', {}, 'Свой цвет'),
        h('div', {class: 'format-color-custom'}, picker, value, tool('Применить', `Применить ${title.toLowerCase()}`, apply))),
      command === 'hiliteColor' ? tool('Без маркера', 'Убрать только цвет маркера', () => { cmd(command, 'transparent'); popup.close(); })
        : tool('Обычный цвет', 'Вернуть обычный цвет букв', () => { cmd(command, getComputedStyle(area).color); popup.close(); })));
    popup.addEventListener('close', () => selectionMenu.resume(popup));
    popup.addEventListener('click', event => { if (event.target === popup) {
      const r = popup.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) popup.close();
    }});
    palettes.push(popup);
    return tool(command === 'foreColor' ? 'A ▾' : '▰ ▾', title, () => selectionMenu.openPalette(popup));
  };
  const palettes = [];
  const formatTool = (label, title, command) => {
    const button = tool(label, title, () => cmd(command));
    button.dataset.command = command; button.setAttribute('aria-pressed', 'false');
    return button;
  };
  const toolbar = h('div', { class: 'toolbar-fmt selection-toolbar', popover: 'manual', hidden: true, role: 'toolbar', 'aria-label': 'Оформление выделенного текста' },
      formatTool(h('b', {}, 'Ж'), 'Жирный (Ctrl+B)', 'bold'),
      formatTool(h('i', {}, 'К'), 'Курсив (Ctrl+I)', 'italic'),
      formatTool(h('u', {}, 'Ч'), 'Подчёркнутый (Ctrl+U)', 'underline'),
    colorTools('Цвет букв', 'foreColor', textPalette, '#7b1fa2'),
    colorTools('Цвет маркера', 'hiliteColor', markerPalette, '#fff176'),
    tool('Tx', 'Убрать оформление', () => { cmd('removeFormat'); cmd('hiliteColor', 'transparent'); }));

  const el = h('div', { class: 'lyrics-editor' }, area, toolbar, ...palettes);
  selectionMenu = attachSelectionMenu({owner: el, area, toolbar});
  return {
    el,
    setValue: markup => { area.innerHTML = renderLyrics(markup, { forEditor: true }); },
    getValue: () => editorToMarkup(area),
    setLoading: on => {
      area.contentEditable = on ? 'false' : 'true';
      area.classList.toggle('loading', on);
      if (on) area.textContent = 'Загружаю…';
    },
  };
}

// Редактор песни. Все правки — черновик, пока не нажата «Сохранить всё».
function songEditor(song, student, { onClose, isNew = false }) {
  const isTeacher = role === 'teacher';
  const folder = student.id;

  // Название
  const titleInput = h('input', { class: 'field', value: song.title, placeholder: 'Название песни', 'aria-label': 'Название песни' });
  if(!isTeacher){titleInput.disabled=true;titleInput.title='Название песни меняет преподаватель';}

  // Текст
  const lyricsEditor = lyricsEditorBox();
  let lyricsOriginal = '';
  let lyricsReady = !song.lyrics;
  if (song.lyrics) {
    lyricsEditor.setLoading(true);
    fileText(folder, song.lyrics.name)
      .then(t => { lyricsEditor.setValue(t); lyricsOriginal = lyricsEditor.getValue(); lyricsReady = true; })
      .catch(e => toast(e.message, 'error'))
      .finally(() => lyricsEditor.setLoading(false));
  }
  const lyricsChanged = () => lyricsReady && lyricsEditor.getValue() !== lyricsOriginal;

  // Перевод (с таким же оформлением, как текст) и заметки.
  const meta = song.meta || {};
  const authorInput=h('input',{class:'field',value:meta.author||'',maxlength:200,placeholder:'Имя автора','aria-label':'Автор'});
  const translationEditor = lyricsEditorBox('Вставьте сюда перевод…');
  translationEditor.setValue(meta.translation || '');
  const translationOriginal = translationEditor.getValue();
  const notesInput = h('textarea', { class: 'field notes-edit', rows: 3, maxlength: 5000, placeholder: 'Подсказки, над чем работать, дыхание, акценты…' });
  notesInput.value = meta.notes || '';
  const metaPatch = () => {
    const p = {};
    if(authorInput.value.trim()!==(meta.author||''))p.author=authorInput.value.trim();
    if (translationEditor.getValue() !== translationOriginal) p.translation = translationEditor.getValue();
    if (notesInput.value.trim() !== (meta.notes || '')) p.notes = notesInput.value.trim();
    return p;
  };

  // Уже загруженные варианты: тип, пометка, «удалить».
  const rows = song.variants.map(v => {
    const kind = kindSelect(v.kind);
    const label = h('input', { class: 'field', value: v.label, placeholder: 'Пометка', 'aria-label': 'Пометка' });
    const row = { v, kind, label, removed: false };
    const delBtn = h('button', {
      class: 'btn small ghost danger', type: 'button', onclick: () => {
        row.removed = !row.removed;
        li.classList.toggle('removed', row.removed);
        delBtn.textContent = row.removed ? 'Вернуть' : 'Удалить';
        kind.disabled = label.disabled = row.removed;
      },
    }, 'Удалить');
    const li = h('li', { class: 'variant-row' },
      h('span', { class: `dot ${v.kind}` }), kind, label,
      h('span', { class: 'muted small file-name', title: v.file.name }, v.file.name), delBtn);
    row.li = li;
    return row;
  });
  const rowChanged = r => r.removed || r.kind.value !== r.v.kind || r.label.value.trim() !== r.v.label;

  // Новые файлы: добавляются в список и загружаются при сохранении.
  const pending = [];
  const pendingList = h('ul', { class: 'variant-list' });
  const picker = h('input', {
    type: 'file', multiple: true, accept: 'audio/*,.mp3,.wav,.m4a,.ogg,.flac', hidden: true,
    onchange: () => {
      for (const f of picker.files) {
        if (!AUDIO_EXT.test(f.name)) { toast(`«${f.name}» — не аудиофайл`, 'error'); continue; }
        // Если файл уже назван «Песня + (пометка).mp3», подставим тип и пометку сами.
        const p = parseFileName(f.name);
        const guessed = p.kind !== 'orig';
        const item = { file: f, kind: kindSelect(guessed ? p.kind : 'minus'), label: h('input', { class: 'field', value: guessed ? p.label : '', placeholder: 'Пометка: медленный, ниже…', 'aria-label': 'Пометка' }) };
        item.bar = h('div', { class: 'progress-bar' });
        item.li = h('li', { class: 'variant-row new' },
          h('span', { class: 'dot new' }), item.kind, item.label,
          h('span', { class: 'muted small file-name', title: f.name }, f.name),
          h('button', {
            class: 'btn small ghost', type: 'button', 'aria-label': 'Убрать', onclick: () => {
              pending.splice(pending.indexOf(item), 1);
              item.li.remove();
            },
          }, '✕'),
          h('div', { class: 'progress row-progress' }, item.bar));
        pending.push(item);
        pendingList.append(item.li);
      }
      picker.value = '';
    },
  });

  const isDirty = () => titleInput.value.trim() !== song.title || lyricsChanged() || rows.some(rowChanged) || pending.length > 0 || Object.keys(metaPatch()).length > 0;
  dirtyEditors.add(isDirty);
  const close = () => { dirtyEditors.delete(isDirty); onClose(); };

  const status = h('span', { class: 'muted small save-status' });
  const saveBtn = h('button', { class: 'btn primary', type: 'button', onclick: saveAll }, 'Сохранить всё');
  const cancelBtn = h('button', {
    class: 'btn ghost', type: 'button', onclick: () => {
      if (isDirty() && !confirm('Закрыть без сохранения? Правки пропадут.')) return;
      close();
    },
  }, 'Отмена');

  async function saveAll() {
    const newTitle = titleInput.value.trim();
    if (!newTitle) { toast('Напишите название песни', 'error'); return titleInput.focus(); }
    if (!lyricsReady && song.lyrics) return toast('Подождите, текст ещё загружается', 'error');
    if (isNew && !pending.length && !lyricsEditor.getValue().trim()) return toast('Добавьте аудиофайл или текст песни', 'error');
    const newKey = songKey(newTitle);
    if (newKey !== song.key && student.songs.some(s => s.key === newKey))
      return toast('Песня с таким названием уже есть', 'error');
    if (!isDirty()) return close();

    const titleChanged = newTitle !== song.title;
    saveBtn.disabled = cancelBtn.disabled = true;
    const step = text => { status.textContent = text; };
    let failed = false;
    const renamedFiles = {};
    try {
      // 1. Удалить отмеченные варианты.
      for (const r of rows.filter(r => isTeacher && r.removed)) {
        step(`Удаляю «${variantName(r.v)}»…`);
        await call('delete', { folder, name: r.v.file.name });
      }
      // 2. Переименовать оставшиеся (новое название, тип или пометка).
      for (const r of rows.filter(r => isTeacher && !r.removed)) {
        const kindOrLabel = r.kind.value !== r.v.kind || r.label.value.trim() !== r.v.label;
        const newName = kindOrLabel
          ? buildFileName(newTitle, r.kind.value, r.label.value, extOf(r.v.file.name))
          : titleChanged ? retitleFileName(r.v.file.name, newTitle) : r.v.file.name;
        if (newName !== r.v.file.name) {
          step(`Переименовываю «${variantName(r.v)}»…`);
          await call('rename', { folder, name: r.v.file.name, newName });
          renamedFiles[r.v.file.name] = newName;
        }
      }
      // 3. Текст песни.
      if(titleChanged && isTeacher) for(const file of song.pdfs || []) {
        await call('rename',{folder,name:file.name,newName:retitleFileName(file.name,newTitle)});
      }
      const lyricsName = `${newTitle}.txt`;
      const text = lyricsEditor.getValue();
      const oldName = song.lyrics?.name;
      if (lyricsChanged() || (oldName && oldName !== lyricsName)) {
        step('Сохраняю текст…');
        if(oldName){
          if(lyricsChanged())await call('saveLyrics',{folder,name:oldName,text,expectedModified:song.lyrics.modified});
          if(oldName!==lyricsName)await call('rename',{folder,name:oldName,newName:lyricsName});
        }else if(text.trim()){
          if(song.variants.length)await call('saveLyrics',{folder,name:lyricsName,text,expectedModified:null});
          else await call('saveText',{folder,name:lyricsName,text});
        }
      }
      // 4. Перевод, заметки; при смене названия — перенести импульс и темп.
      const patch = metaPatch();
      const removedTempo = Object.fromEntries(rows.filter(r => r.removed).map(r => [r.v.file.name, null]));
      if(Object.keys(patch).length){
        step('Сохраняю перевод и заметки…');
        await call('editSong',{folder,song:song.key || newKey,patch,expectedPatch:{notes:meta.notes || '',translation:meta.translation || '',author:meta.author || ''}});
      }
      if (newKey !== song.key || Object.keys(renamedFiles).length || Object.keys(removedTempo).length) {
        await saveMeta(folder, song.key || newKey, {
          patch: { tempo: removedTempo },
          renameTo: newKey, renameFiles: renamedFiles,
        });
      }
      // 5. Загрузить новые файлы.
      for (const [i, p] of (isTeacher ? pending : []).entries()) {
        const name = buildFileName(newTitle, p.kind.value, p.label.value, extOf(p.file.name));
        step(`Загружаю файл ${i + 1} из ${pending.length}…`);
        try {
          await uploadFile(folder, name, p.file, x => { p.bar.style.width = `${Math.round(x * 100)}%`; });
        } catch (e) {
          throw new Error(e.status === 409 ? `Вариант «${name}» уже есть — поставьте другую пометку` : e.message);
        }
      }
    } catch (e) {
      failed = true;
      toast(`Не всё сохранилось: ${e.message}`, 'error');
      status.textContent='Не удалось завершить сохранение. Правки остались в этом редакторе.';
      saveBtn.disabled=cancelBtn.disabled=false;
    }
    if(failed)return;
    dirtyEditors.delete(isDirty);
    // При ошибке оставляем редактор открытым (уже с тем, что успело сохраниться).
    openEditor = failed ? `${folder}|${songKey(newTitle)}` : null;
    if (isNew && !failed) onClose();
    if (!failed && parseRoute(location.hash)?.song && songKey(newTitle) !== song.key) {
      history.replaceState(null, '', songPath(role, libraryKey, folder, songKey(newTitle), ownId));
    }
    await mutate(async () => {}, failed ? null : 'Сохранено');
  }

  // Копирование другому ученику и удаление песни — отдельные действия, срабатывают сразу.
  const extra = [];
  if (!isNew && isTeacher) {
    const others = library.filter(s => s.id !== folder);
    const sel = h('select', { class: 'field' }, others.map(s => h('option', { value: s.id }, s.name)));
    extra.push(h('div', { class: 'row' }, h('span', { class: 'small' }, 'Дать эту песню ученику:'), sel,
      h('button', {
        class: 'btn small', type: 'button', onclick: () => {
          const to = others.find(s => s.id === sel.value);
          mutate(() => call('copyTo', { folder, to: sel.value, names: songFiles(song), song: song.key }), `Скопировано: ${to.name}`);
        },
      }, 'Скопировать')));
  }
  if (!isNew && isTeacher) {
    extra.push(h('div', { class: 'row' }, h('button', {
      class: 'btn small danger', type: 'button', onclick: () => {
        if (!confirm(`Удалить песню «${song.title}» целиком (все варианты, текст и документы)?`)) return;
        dirtyEditors.delete(isDirty);
        openEditor = null;
        mutate(async () => {
          for (const name of songFiles(song)) await call('delete', { folder, name });
          await saveMeta(folder, song.key, { remove: true });
        }, 'Песня удалена');
      },
    }, 'Удалить песню целиком')));
  }

  return h('div', { class: `editor-inner${isNew ? ' card' : ''}` },
    isNew ? h('h3', { class: 'editor-title' }, 'Новая песня') : null,
    h('div', { class: 'edit-section' }, h('h3', {}, 'Название'), titleInput),
    h('div', { class: 'edit-section' },h('label',{class:'dialog-field'},'Автор',authorInput)),
    h('div', { class: 'edit-section' }, h('h3', {}, 'Текст песни'), lyricsEditor.el),
    h('div', { class: 'edit-section' }, h('h3', {}, 'Перевод'),
      h('p', { class: 'muted small' }, 'Для песен на другом языке. Если перевода нет — оставьте пустым.'),
      translationEditor.el),
    h('div', { class: 'edit-section' }, h('h3', {}, 'Заметки'), notesInput),
    isTeacher && h('div', { class: 'edit-section' },
      h('h3', {}, 'Аудио'),
      rows.length ? h('ul', { class: 'variant-list' }, rows.map(r => r.li)) : null,
      pendingList,
      picker,
      h('button', { class: 'btn small', type: 'button', onclick: () => picker.click() }, '+ Добавить аудиофайл'),
      h('p', { class: 'muted small' }, 'Файлы загрузятся на Диск, когда вы нажмёте «Сохранить всё».')),
    extra.length ? h('div', { class: 'edit-section' }, h('h3', {}, 'Другие действия'), ...extra) : null,
    h('div', { class: 'editor-footer' }, status, cancelBtn, saveBtn));
}

function addSongForm(student, close) {
  const empty = { title: '', key: '', variants: [], lyrics: null };
  const form = songEditor(empty, student, { onClose: close, isNew: true });
  setTimeout(() => form.querySelector('input')?.focus());
  return form;
}

// ---------- Плеер ----------
const player = (() => {
  const audio = new Audio();
  audio.preload = 'auto';
  audio.id = 'song-audio'; audio.setAttribute('playsinline', ''); audio.hidden = true;
  document.body.append(audio);
  for(const event of ['timeupdate','play','pause','seeked','loadedmetadata','emptied']) audio.addEventListener(event,()=>document.dispatchEvent(new Event('songs:playback')));
  playbackSession();
  const bar = document.getElementById('player');
  const $ = sel => bar.querySelector(sel);
  const title = $('.p-title'), sub = $('.p-sub'), playBtn = $('.p-play'),
    seek = $('.p-seek'), cur = $('.p-cur'), dur = $('.p-dur'),
    loopBtn = $('.p-loop'), speed = $('.p-speed'), dl = $('.p-dl'), impulseEl = $('.p-impulse');
  $('.p-controls').append(loopBtn);
  const moreButton=h('button',{class:'p-more p-btn',type:'button',title:'Работа с треком: высота и скорость','aria-label':'Работа с треком','aria-expanded':'false',onclick:()=>audioTools.toggle()},uiIcon('tools'));
  $('.p-metro')?.remove();$('.p-metro-btn')?.remove();
  const actionRow=h('div',{class:'p-head-actions'}),head=h('div',{class:'p-header'}),waveRow=h('div',{class:'p-wave-row'});
  actionRow.append($('.p-text'),moreButton,$('.p-close'));head.append($('.p-info'),actionRow);
  const wave=$('.p-waveform');waveRow.append(cur,wave,dur);seek.hidden=true;$('.p-timeline').hidden=true;
  bar.prepend(head);head.after(waveRow);waveRow.after($('.p-controls'));
  const textSymbol=$('.p-text');textSymbol.replaceChildren(uiIcon('lyrics'));textSymbol.title='Текст песни';textSymbol.setAttribute('aria-label','Текст песни');
  const recordDirection=document.createElementNS('http://www.w3.org/2000/svg','svg');recordDirection.setAttribute('viewBox','0 0 24 24');recordDirection.classList.add('record-choice-direction');recordDirection.setAttribute('aria-hidden','true');
  const directionPath=document.createElementNS(recordDirection.namespaceURI,'path');recordDirection.append(directionPath);
  const setRecordDirection=direction=>{directionPath.setAttribute('d',direction==='above'?'M5 17 12 5l7 12Z':direction==='below'?'M5 7h14l-7 12Z':'M7 4v16l13-8Z');};setRecordDirection('closed');
  const note=uiIcon('lyrics');note.classList.add('record-choice-note');note.querySelector('path').setAttribute('d','M9 18V5l11-2v13M9 8l11-2M9 18a3 3 0 1 1-3-3c1.66 0 3 .9 3 3ZM20 16a3 3 0 1 1-3-3c1.66 0 3 .9 3 3Z');
  const recordButton=h('button',{type:'button',class:'p-record-choice',title:'Выбрать запись','aria-label':'Выбрать запись','aria-expanded':'false',onclick:()=>{
    if(!current)return;
    if(recordButton.getAttribute('aria-expanded')==='true')return closeContextPanel();
    const menu=h('div',{class:'context-menu-list'},current.song.variants.map(variant=>h('button',{type:'button',class:'context-menu-item','aria-pressed':String(variant.file.name===current.v.file.name),onclick:()=>{closeContextPanel();if(variant.file.name!==current.v.file.name)play(current.song,variant,current.student);}},variantName(variant))));contextPanel(recordButton,'Выбрать запись',menu,{onPlacement:setRecordDirection,onClose:()=>setRecordDirection('closed')});
  }},note,recordDirection);$('.p-info').append(recordButton);
  const playerAuthor=h('span',{class:'p-author',hidden:true});$('.p-info').append(playerAuthor);
  let current = null;
  let token = 0;
  let playbackController = null;
  const textButton = $('.p-text');
  const playerReading = h('section', {id: 'player-reading', class: 'p-reading', hidden: true, 'aria-label': 'Текст в плеере'});
  bar.append(playerReading);
  let readingView = null;
  let readingStamp = null;
  const readingRevision = song => JSON.stringify([song.lyrics, song.meta?.timings, song.meta?.timingsByTrack, song.meta?.translation]);
  function closePlayerReading() {
    playerReading.hidden = true;
    textButton.setAttribute('aria-expanded', 'false');
    bar.classList.remove('with-lyrics');
  }
  function resetPlayerReading() {
    closePlayerReading();
    readingView = null;
    readingStamp = null;
    playerReading.replaceChildren();
    textButton.hidden = !current?.song.lyrics && !current?.song.meta?.translation;
  }
  function openPlayerText(mode='original') {
    if(!current)return;
    if(!readingView){
      readingView=songReading(current.song,current.student,{inPlayer:true});readingStamp=readingRevision(current.song);
      playerReading.append(h('div',{class:'p-reading-head'},h('strong',{},current.song.title),h('button',{type:'button',class:'link-btn',onclick:closePlayerReading,'aria-label':'Свернуть текст в плеере'},'Свернуть ↓')),readingView.panel);
    }
    readingView.set(mode);playerReading.hidden=false;textButton.setAttribute('aria-expanded','true');bar.classList.add('with-lyrics');
  }
  textButton.addEventListener('click',()=>{
    if(!current)return;
    const choices=[...(current.song.lyrics?[['original','Оригинал']]:[]),...(current.song.meta?.translation?[['translation','Перевод']]:[]),...(current.song.lyrics&&current.song.meta?.translation?[['both','Рядом']]:[])];
    const menu=h('div',{class:'context-menu-list'},choices.map(([mode,label])=>h('button',{class:'context-menu-item',type:'button','aria-pressed':String(!playerReading.hidden&&readingView?.getMode()===mode),onclick:()=>{closeContextPanel();openPlayerText(mode);}},label)));
    if(!playerReading.hidden)menu.append(h('button',{class:'context-menu-item',type:'button',onclick:()=>{closeContextPanel();closePlayerReading();}},'Свернуть текст'));
    contextPanel(textButton,'Текст песни',menu);
  });
  let wavePeaks = null, waveController = null;
  const waveStatus = $('.waveform-status');
  const progress = () => audio.duration ? audio.currentTime / audio.duration : 0;
  function paintWave() {
    document.querySelectorAll('.waveform-canvas').forEach(canvas => {
      if (canvas.closest('[hidden]')) return;
      drawWaveform(canvas, wavePeaks, progress());
    });
  }
  function cancelWave() {
    waveController?.abort(); waveController = null; wavePeaks = null;
    waveStatus.textContent = ''; paintWave();
  }
  async function prepareWave(cur, requested = false) {
    const cache = `songs:wave:1:${cur.id}:${cur.v.file.modified}:${cur.v.file.size}`;
    try {
      const saved = JSON.parse(localGet(cache));
      if (Array.isArray(saved) && saved.length > 0 && saved.length <= 2048 && saved.every(x => Number.isFinite(x) && x >= 0 && x <= 1)) {
        wavePeaks = Float32Array.from(saved); waveStatus.textContent = ''; markActive(); return;
      }
    } catch {}
    // Native playback starts without an extra full-track download and decode.
    // The server returns cached peaks without downloading the full audio again.
    if (waveController) return;
    const controller = new AbortController(); waveController = controller;
    waveStatus.textContent = 'Готовим волновую форму…';
    try {
      const result=await trackAnalysis(cur.student,cur.v);
      const peaks=Float32Array.from(result.peaks);
      if (controller.signal.aborted || current !== cur) return;
      wavePeaks = peaks; waveStatus.textContent = '';
      localSet(cache, JSON.stringify(Array.from(peaks, x => Math.round(x * 1000) / 1000)));
      markActive();
    } catch (e) {
      if (!controller.signal.aborted && current === cur) waveStatus.textContent = 'Волновая форма недоступна';
    } finally { if (waveController === controller) waveController = null; }
  }

  waveStatus.addEventListener('click', () => { if (current?.url) prepareWave(current, true); });
  const fmt = t => {
    if (!isFinite(t)) return '0:00';
    t = Math.floor(t);
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };

  const timeline = attachProgress(audio, {seek, current: cur, duration: dur, format: fmt,
    canSeek: () => !!current?.url, onUpdate: paintWave});
  attachWaveformSeek(audio,wave,timeline,{canSeek:()=>!!current?.url});
  function markActive() {
    document.querySelectorAll('.chip.active, .chip.is-playing').forEach(c => {c.classList.remove('active','is-playing');});
    document.querySelectorAll('.song').forEach(card => {
      const selected = !!current && card.dataset.songId === `${current.student.id}|${current.song.key}`;
      card.classList.toggle('selected-song', selected);
      const wave = card.querySelector('.song-wave'); if (wave) wave.hidden = !selected || !wavePeaks;
    });
    document.querySelectorAll('.chip').forEach(c => {
      if (current && c.dataset.id === current.id) c.classList.add('active');
      const playing = !!current && c.dataset.id === current.id && !audio.paused;
      c.classList.toggle('is-playing',playing);
      c.setAttribute('aria-label',`${playing?'Пауза':'Играть'} · ${c.textContent.trim()}`);
    });
    paintWave();
  }

  function failed(text) {
    sub.textContent = text;
    playBtn.classList.remove('playing');
    bar.classList.remove('busy');
  }
  async function startAudio() {
    const selected = current, my = token;
    playbackSession();
    try {
      await audio.play();
      if (my !== token || selected !== current) return false;
      if (current?.url) sub.textContent = variantName(current.v) + (current.url.startsWith('blob:') ? ' · резервная копия' : '');
      return true;
    }
    catch (error) {
      if (my !== token || selected !== current || error.name === 'AbortError') return false;
      if (error.name !== 'NotAllowedError') throw error;
      failed('Запись готова. Нажмите ▶, чтобы начать.');
      playBtn.setAttribute('aria-label', 'Играть');
      return false;
    }
  }
  const toggleAudio = () => {
    if (!current?.url) return;
    if (!audio.paused) audio.pause();
    else startAudio().catch(error => failed('Не удалось продолжить запись: ' + error.message));
  };
  attachMediaControls(audio, {
    play: () => {if (current?.url) startAudio().catch(() => failed('Нажмите ▶, чтобы продолжить.'));},
    stop: () => {audio.pause(); audio.currentTime = 0;}
  });

  async function tryReserve() {
    if (!storageState().available || !current || current.url?.startsWith('blob:')) return false;
    if (current.recovery) return current.recovery;
    if (current.reserveTried) return false;
    current.reserveTried = true;
    const my = token, selected = current;
    const position = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const rate = audio.playbackRate;
    audio.pause(); cancelWave();
    bar.classList.add('busy'); sub.textContent = 'Загружаю запись из резервной копии…';
    selected.recovery = (async () => {
      const url = await reserveFileUrl(selected.student.id, selected.v.file.name, {
        signal: playbackController?.signal,
        onProgress: value => { if (my === token) sub.textContent = `Загружаю резервную запись · ${Math.round(value * 100)}%`; }
      });
      if (my !== token || current !== selected) return true;
      selected.url = url; audio.src = url; audio.playbackRate = rate;
      if (position) audio.addEventListener('loadedmetadata', () => {
        if (my === token) audio.currentTime = Math.min(position, audio.duration || position);
      }, {once: true});
      dl.href = url; prepareWave(selected);
      sub.textContent = variantName(selected.v) + ' · резервная копия';
      await startAudio();
      if (my === token) bar.classList.remove('busy');
      return true;
    })();
    return selected.recovery;
  }

  async function play(song, v, student, {seekTo = null} = {}) {
    const id = `${student.id}|${v.file.name}`;
    if (current && current.id === id) {
      if (seekTo != null) {
        current.seekTo = seekTo;
        if (current.url) { timeline.seekTo(seekTo); await startAudio(); }
        return;
      }
      return toggleAudio();
    }
    const my = ++token;
    playbackController?.abort(); playbackController = new AbortController();
    cancelWave();
   
   
    audio.pause();
    playbackSession(); primeAudio(audio);
    const keepReading = current?.student.id === student.id && current.song.key === song.key && (!readingView || readingStamp === readingRevision(song));
    current = { id, song, v, student, url: null, seekTo };
    if (!keepReading) resetPlayerReading();
    dl.removeAttribute('href');
    timeline.reset();
    bar.hidden = false;
    audioTools.sync();
    document.body.classList.add('has-player');
    impulseEl.hidden = !song.meta?.impulse;
    impulseEl.textContent = song.meta?.impulse || '';
    title.textContent = song.title;
    playerAuthor.hidden=!song.meta?.author;playerAuthor.textContent=song.meta?.author?'Автор: '+song.meta.author:'';
    sub.textContent = variantName(v);
    seek.value = 0; seek.style.setProperty('--p', '0%'); cur.textContent = '0:00'; dur.textContent = '0:00';
    bar.classList.add('busy');
    markActive();
    try {
      const url = await fileUrl(student.id, v.file.name, {
        signal: playbackController.signal,
        onProgress: value => { if (my === token) sub.textContent = `Загружаю резервную запись · ${Math.round(value * 100)}%`; }
      });
      if (my !== token) return;
      sub.textContent = variantName(v) + (url.startsWith('blob:') ? ' · резервная копия' : '');
      current.url = url; current.originalUrl=url;
      prepareWave(current);
      const wasRate = audio.playbackRate;
      audio.src = url;
      audio.playbackRate = wasRate;
      if (current.seekTo != null) audio.addEventListener('loadedmetadata', () => {
        if (my === token && current.seekTo != null) timeline.seekTo(current.seekTo);
      }, {once:true, signal: playbackController.signal});
      dl.href = url;
      if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: variantName(v) });
      }
      await startAudio();
    } catch (e) {
      if (my === token && e.name !== 'AbortError') {
        try { if (!(await tryReserve()) && my === token) failed('Не удалось запустить: ' + e.message); }
        catch (error) { if (my === token) failed('Не удалось открыть резерв: ' + error.message); }
      }
    } finally {
      if (my === token) bar.classList.remove('busy');
    }
  }

  playBtn.addEventListener('click', toggleAudio);
  $('.p-start').addEventListener('click', () => timeline.seekTo(0));
  $('.p-return').addEventListener('click',()=>{if(current)location.hash=songPath(role,libraryKey,current.student.id,current.song.key,ownId,current.student.alias);});
  $('.p-back').addEventListener('click', () => timeline.seekTo(audio.currentTime - 5));
  $('.p-fwd').addEventListener('click', () => timeline.seekTo(audio.currentTime + 5));
  $('.p-controls').append(loopBtn);
  loopBtn.addEventListener('click', () => {
    audio.loop = !audio.loop;
    loopBtn.setAttribute('aria-pressed', String(audio.loop));
  });
  const speedLabel = $('.p-speed-value');
  const setSpeed = value => {
    const number = Math.min(1.5, Math.max(0.5, Number(value) || 1));
    audio.playbackRate = number; speed.value = String(number); speedLabel.textContent = `${number.toFixed(2)}×`;
  };
  speed.addEventListener('input', () => setSpeed(speed.value));
  $('.p-speed-reset').addEventListener('click', () => setSpeed(1));
  const audioTools=attachAudioTools({h,bar,audio,call,current:()=>current,role:()=>role,toast,onPublished:()=>route(true,true),
    async replaceSource(selected,url){
      if(current!==selected)return;
      const position=audio.currentTime,playing=!audio.paused,rate=audio.playbackRate;
      audio.pause();selected.url=url;audio.src=url;audio.playbackRate=rate;
      audio.addEventListener('loadedmetadata',()=>{if(current===selected){timeline.seekTo(position);if(playing)startAudio().catch(e=>failed(e.message));}},{once:true,signal:playbackController.signal});
      audio.load();
    }});
  dl.addEventListener('click', event => { event.preventDefault(); if (current) downloadVariant(current.student, current.v, dl); });
  $('.p-close').addEventListener('click', () => {
    audioTools.close();closeContextPanel();
    playbackController?.abort();
    audio.pause();
    token++;
    cancelWave();
   
    current = null;
    resetPlayerReading();
    audio.removeAttribute('src'); audio.load(); timeline.reset();
    bar.hidden = true;
    document.body.classList.remove('has-player');
    markActive();
  });

  audio.addEventListener('seeked', paintWave);
  const measurePlayer=()=>{
    const factor=Number(document.documentElement.dataset.interfaceScale||100)/100;
    document.documentElement.style.setProperty('--player-height', `${bar.hidden ? 0 : bar.getBoundingClientRect().height/factor}px`);
    paintWave();
  };
  new ResizeObserver(measurePlayer).observe(bar);document.addEventListener('songs:layout',measurePlayer);
  new ResizeObserver(paintWave).observe(main);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paintWave);
  audio.addEventListener('play', () => { markActive(); playBtn.classList.add('playing'); playBtn.setAttribute('aria-label', 'Пауза'); });
  audio.addEventListener('pause', () => { markActive(); playBtn.classList.remove('playing'); playBtn.setAttribute('aria-label', 'Играть'); });
  audio.addEventListener('error', () => {
    const my = token;
    if (current) tryReserve().then(recovered => {
      if (!recovered && my === token) failed('Не удалось загрузить запись. Попробуйте ещё раз.');
    }).catch(error => { if (my === token) failed('Не удалось открыть резерв: ' + error.message); });
  });
  let stallTimer;
  const cancelStall = () => clearTimeout(stallTimer);
  audio.addEventListener('waiting', () => {
    bar.classList.add('busy'); cancelStall();
    if (storageState().available) {
      const my = token;
      stallTimer = setTimeout(() => {
        if (my === token && !audio.paused) tryReserve().catch(error => {
          if (my === token) failed('Не удалось открыть резерв: ' + error.message);
        });
      }, 15000);
    }
  });
  audio.addEventListener('pause', cancelStall);
  audio.addEventListener('playing', () => { cancelStall(); bar.classList.remove('busy'); });

  // Пробел — пауза/продолжить, если не печатаем в поле.
  document.addEventListener('keydown', e => {
    if (e.code !== 'Space' || !current || e.target.closest('input, select, textarea, button, summary, [contenteditable], [role="textbox"]')) return;
    e.preventDefault();
    toggleAudio();
  });

  // После перерисовки страницы подсветить играющий вариант.
  new MutationObserver(markActive).observe(main, { childList: true, subtree: true });

  return { play,
    selectVariant(song,variant,student) {
      const same=current?.student.id===student.id&&current.v.file.name===variant.file.name;
      if(same)return current.url?(audio.paused?startAudio():Promise.resolve(true)):Promise.resolve(false);
      return play(song,variant,student);
    },
    activeTrackFor(student,song) {return current?.student.id===student.id && current.song.key===song.key ? current.v.file.name : null;},
    seekFor(student,song,filename,fraction) {if(current?.student.id===student.id && current.song.key===song.key && current.v.file.name===filename && Number.isFinite(audio.duration)) timeline.seekTo(Math.max(0,Math.min(1,fraction))*audio.duration);},
    seekVariant(song, variant, student, seconds) { return play(song, variant, student, {seekTo: seconds}); },
    stop() { if (current) $('.p-close').click(); },
    restrictTo(spaces) {
      if (!current) return;
      const student = spaces.find(space => space.id === current.student.id);
      if (!student) return $('.p-close').click();
      const song = student.songs.find(song => song.key === current.song.key);
      if (!song) return $('.p-close').click();
      const changed = readingView && readingStamp !== readingRevision(song);
      current.student = student;
      current.song = song;
      playerAuthor.hidden=!song.meta?.author;playerAuthor.textContent=song.meta?.author?'Автор: '+song.meta.author:'';
      if (changed) {
        const wasOpen = !playerReading.hidden;
        resetPlayerReading();
        if (wasOpen && !textButton.hidden) openPlayerText();
      }
    },
    positionFor(student, song, filename = null) { return !!current?.url && current?.student.id === student.id && current?.song.key === song.key && (!filename || current?.v.file.name === filename) ? audio.currentTime : null; },
    stopSongMetronome() { /* Kept as a compatibility hook for independent rhythms. */ } };
})();

// Виджет находится вне перерисовываемой библиотеки и остаётся на экране
// при поиске, прокрутке, переходах к ученикам и закрытии плеера.
const standalone = (() => {
  const metro = new StandaloneMetronome();
  const beatControls = beatMaskControls(metro, 'songs:metro:mask:standalone');
  const savedPattern = localGet('songs:standalone:pattern');
  metro.setPattern(Object.hasOwn(DRUM_PATTERNS, savedPattern) ? savedPattern : 'click');
  const storedTempo = Number(localGet('songs:standalone:bpm'));
  metro.setTempo(storedTempo >= 1 && storedTempo <= 999 ? storedTempo : 120);
  const storedVolume = localGet('songs:standalone:volume');
  const volume = storedVolume === null ? 0.6 : Number(storedVolume);
  metro.setVolume(Number.isFinite(volume) && volume >= 0 && volume <= 1 ? volume : 0.6);
  metro.setAccent(localGet('songs:standalone:accent')!=='false');
  let visibleRole=null;
  const dot = h('span', { class: 'm-dot', 'aria-hidden': 'true' });
  const pattern = h('select', { class: 'standalone-pattern', 'aria-label': 'Ритм самостоятельного метронома', onchange: e => {
    if(role!=='teacher'){e.target.value='click';metro.setPattern('click');return;}
    metro.setPattern(e.target.value); localSet('songs:standalone:pattern', e.target.value);
  } }, Object.entries(DRUM_PATTERNS).map(([id, info]) => h('option', { value: id }, info.name)));
  pattern.value = metro.pattern;
  const bpm = h('input', { class: 'standalone-bpm', type: 'text', inputmode: 'decimal', value: metro.bpm, 'aria-label': 'Темп самостоятельного метронома', title: 'От 1 до 999 BPM, можно вводить дробное число' });
  const toggle = h('button', { class: 'btn primary small', type: 'button', 'aria-pressed': 'false', onclick: () => {
    if (metro.on) return stop();
    if (!setTempo(bpm.value)) return;
    try { player.stopSongMetronome(); metro.start(); update(); }
    catch (e) { stop(); toast('Не удалось включить метроном: ' + e.message, 'error'); }
  } }, 'Запустить');
  const accentInput=h('input',{type:'checkbox',role:'switch',class:'standalone-accent-input','aria-label':'Акцент на первую долю',checked:metro.accent,onchange:()=>{metro.setAccent(accentInput.checked);localSet('songs:standalone:accent',String(accentInput.checked));}});
  const widget = h('section', { class: 'standalone-widget', hidden: true, 'aria-label': 'Самостоятельный метроном' },
    h('div', { class: 'standalone-inner' },
      h('div', { class: 'standalone-title' }, dot, h('strong', {}, 'Метроном'), h('span', { class: 'muted small' }, 'без песни')),
      h('div', { class: 'standalone-controls' },
        pattern,
        h('button', { class: 'm-btn standalone-decrease', type: 'button', 'aria-label': 'Уменьшить самостоятельный темп на 1', onclick: () => setTempo(Math.max(1, metro.bpm - 1)) }, '−'),
        h('label', { class: 'm-tempo' }, bpm),
        h('button', { class: 'm-btn standalone-increase', type: 'button', 'aria-label': 'Увеличить самостоятельный темп на 1', onclick: () => setTempo(Math.min(999, metro.bpm + 1)) }, '+'),
        toggle,
        h('input', { class: 'm-vol', type: 'range', min: 0, max: 1, step: 0.05, value: metro.volume, 'aria-label': 'Громкость самостоятельного метронома', oninput: e => {
          metro.setVolume(Number(e.target.value)); localSet('songs:standalone:volume', metro.volume);
        } })), beatControls.el,h('label',{class:'standalone-accent'},h('span',{},'Акцент на первую долю'),accentInput)),
    h('p', {class: 'metro-background-note muted small'}, 'Щелчки в браузере могут прерваться при блокировке экрана.'));
  const summary=h('summary',{class:'metronome-summary'},'Метроном');
  const disclosure=h('details',{class:'metronome-disclosure'},summary,...widget.childNodes);
  const expanded=localGet('songs:standalone:expanded');
  disclosure.open=expanded==='true'||expanded==null&&document.documentElement.dataset.layout==='wide'&&document.documentElement.dataset.shortViewport!=='true';
  disclosure.addEventListener('toggle',()=>localSet('songs:standalone:expanded',String(disclosure.open)));
  widget.replaceChildren(disclosure);main.before(widget);
  widget.addEventListener('click',event=>{
    if(event.target.closest('summary,button,input,select,label,a,[role=button]'))return;
    disclosure.open=!disclosure.open;
  });
  function update() { toggle.textContent = metro.on ? 'Остановить' : 'Запустить'; toggle.setAttribute('aria-pressed', String(metro.on));summary.textContent='Метроном';widget.classList.toggle('is-running',metro.on);summary.setAttribute('aria-label',metro.on?'Метроном работает. Раскрыть или свернуть':'Метроном. Раскрыть или свернуть'); }
  function stop() { metro.stop(); dot.classList.remove('beat'); update(); }
  function setTempo(value) {
    const number = Number(String(value).replace(',', '.'));
    if (!Number.isFinite(number) || number < 1 || number > 999) {
      bpm.value = String(metro.bpm); toast('Введите темп от 1 до 999 BPM'); return false;
    }
    metro.setTempo(number); bpm.value = String(number); localSet('songs:standalone:bpm', number);update();return true;
  }
  bpm.addEventListener('change', () => setTempo(bpm.value));
  bpm.addEventListener('keydown', e => { if (e.key === 'Enter') { setTempo(bpm.value); bpm.blur(); } });
  metro.onBeat = (slot, audible) => { beatControls.pulse(slot); dot.classList.remove('beat'); if (audible) { void dot.offsetWidth; dot.classList.add('beat'); } };
  window.addEventListener('pagehide', stop);
  document.addEventListener('songs:identity-change',()=>{stop();visibleRole=null;metro.setPattern('click');pattern.value='click';});
  return { stop, setVisible(visible) {
    visible=!!visible&&['teacher','student'].includes(role);
    widget.hidden = !visible;
    widget.dataset.role=role||'anonymous';
    pattern.hidden = role!=='teacher';
    if(visibleRole!==role&&visible){
      stop();
      const saved=localGet('songs:standalone:pattern');const next=role==='teacher'&&Object.hasOwn(DRUM_PATTERNS,saved)?saved:'click';
      metro.setPattern(next);pattern.value=next;visibleRole=role;
    }
    if(role!=='teacher'&&metro.pattern!=='click'){metro.setPattern('click');pattern.value='click';}
    if (!visible) stop();
  } };
})();

route();



