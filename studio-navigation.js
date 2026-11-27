import {initEclipse} from './theme-eclipse.js?v=clockwise1';
// Keep the existing theme/scale preference handlers and storage keys intact.
const root=document.documentElement,theme=document.querySelector('.theme-choice'),toggle=document.querySelector('.theme-eclipse');
const dark=()=>root.dataset.theme==='dark'||root.dataset.theme!=='light'&&matchMedia('(prefers-color-scheme:dark)').matches;
const animateEclipse=initEclipse(toggle,dark);
function paintTheme(){if(!toggle)return;toggle.classList.toggle('is-dark',dark());toggle.setAttribute('aria-pressed',String(dark()));toggle.title=dark()?'Включить светлую тему':'Включить тёмную тему';toggle.setAttribute('aria-label',toggle.title);animateEclipse();}
toggle?.addEventListener('click',()=>{theme.value=dark()?'light':'dark';theme.dispatchEvent(new Event('change',{bubbles:true}));paintTheme();});
paintTheme();new MutationObserver(paintTheme).observe(root,{attributes:true,attributeFilter:['data-theme']});matchMedia('(prefers-color-scheme:dark)').addEventListener('change',paintTheme);
const tools=document.querySelector('.studio-tools');
function accountToRight(){const account=document.querySelector('.personal-access-controls');if(account&&account.parentElement!==tools)tools.append(account);}
accountToRight();new MutationObserver(accountToRight).observe(document.querySelector('.studio-header'),{childList:true,subtree:true});
for(const details of document.querySelectorAll('.scale-menu')){
  details.addEventListener('change',()=>{details.open=false;});
  document.addEventListener('click',event=>{if(!details.contains(event.target))details.open=false;});
}
document.addEventListener('keydown',event=>{if(event.key==='Escape')document.querySelectorAll('.scale-menu,.personal-access-menu,.more,.song-order-actions').forEach(menu=>menu.open=false);});
document.addEventListener('toggle',event=>{if(event.target.matches?.('.scale-menu,.personal-access-menu,.more,.song-order-actions')&&event.target.open)document.querySelectorAll('.scale-menu[open],.personal-access-menu[open]').forEach(menu=>{if(menu!==event.target)menu.open=false;});},true);
document.addEventListener('click',event=>{document.querySelectorAll('.personal-access-menu[open],.scale-menu[open],.more[open],.song-order-actions[open]').forEach(menu=>{if(!menu.contains(event.target))menu.open=false;});});


