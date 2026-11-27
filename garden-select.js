// Branded single-select controls. Native selects remain the source of truth:
// values, form submissions, required/disabled states and existing change handlers
// are deliberately kept intact.
const controls = new WeakMap();
let nextId = 0, opened = null, observer = null;
const attr = (node, name, value) => {
  if (value == null) { if (node.hasAttribute(name)) node.removeAttribute(name); }
  else if (node.getAttribute(name) !== String(value)) node.setAttribute(name, String(value));
};
const toggleClass = (node, name, value) => { if (node.classList.contains(name) !== value) node.classList.toggle(name, value); };
const supported = select => select instanceof HTMLSelectElement && !select.multiple && select.size <= 1
  && !select.matches('.theme-choice,[data-native-select]') && !select.closest('.visually-hidden');
const optionDisabled = option => option.disabled || option.parentElement?.matches('optgroup[disabled]');
function fieldName(select, wrapper) {
  const labelled = select.getAttribute('aria-labelledby');
  if (labelled) return labelled.split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ').trim();
  if (select.getAttribute('aria-label')) return select.getAttribute('aria-label');
  const label = select.labels?.[0];
  const text = label && [...label.childNodes].filter(node => node !== select && node !== wrapper).map(node => node.textContent).join(' ').trim();
  return text || select.title || 'Выбор';
}
function sync(control) {
  const {select,button,value,wrapper} = control;
  const option = select.selectedOptions[0];
  const label = option?.label || option?.textContent || 'Выбрать';
  if (value.textContent !== label) value.textContent = label;
  if (button.disabled !== select.disabled) button.disabled = select.disabled;
  if (wrapper.hidden !== select.hidden) wrapper.hidden = select.hidden;
  attr(button,'aria-label',fieldName(select,wrapper));
  attr(button,'aria-required',select.required ? 'true' : null);
  attr(button,'aria-invalid',select.getAttribute('aria-invalid'));
  attr(button,'aria-describedby',select.getAttribute('aria-describedby'));
  const kind = [...select.classList].filter(name => name !== 'garden-select-native').join(' ');
  attr(wrapper,'data-select-kind',kind);
  if (opened?.control === control && (select.disabled || select.hidden || !select.isConnected)) close(false);
  if (opened?.control === control) opened.items.forEach(item=>{
    attr(item.element,'aria-selected',String(item.option.selected));
    attr(item.element,'aria-disabled',String(!!optionDisabled(item.option)));
  });
}
function syncAll() {
  document.querySelectorAll('select').forEach(select => {
    if (!supported(select)) return;
    const control = controls.get(select);
    if (control) sync(control); else enhance(select);
  });
  if (opened && (!opened.control.select.isConnected || !opened.control.button.getClientRects().length)) close(false);
}
function restoreFocus(control) {
  const {button} = control;
  if (!button.isConnected) return;
  const closedDetails = button.closest('details:not([open])');
  if (closedDetails) closedDetails.querySelector('summary')?.focus({preventScroll:true});
  else if (button.getClientRects().length && !button.disabled) button.focus({preventScroll:true});
}
function close(focus = true) {
  const state = opened;
  if (!state) return;
  opened = null;
  attr(state.control.button,'aria-expanded','false');
  attr(state.control.button,'aria-activedescendant',null);
  try { if (state.panel.matches(':popover-open')) state.panel.hidePopover(); } catch { /* Old browsers use the positioned fallback. */ }
  state.panel.remove();
  if (focus) restoreFocus(state.control);
}
function fit() {
  if (!opened) return;
  const {control,panel} = opened;
  if (!control.button.isConnected || !control.button.getClientRects().length) return close(false);
  const anchor = control.button.getBoundingClientRect();
  const viewport = window.visualViewport;
  const leftEdge = viewport?.offsetLeft || 0, topEdge = viewport?.offsetTop || 0;
  const width = viewport?.width || innerWidth, height = viewport?.height || innerHeight;
  const zoom = Number(document.documentElement.dataset.interfaceScale || 100) / 100;
  const available = Math.max(100,width - 24);
  const preferred = Math.max(anchor.width,260 * zoom);
  panel.style.width = Math.min(preferred,available) / zoom + 'px';
  panel.style.maxHeight = Math.max(80,height - 24) / zoom + 'px';
  // Measure the effective zoom, including top-layer popovers in a zoomed root.
  const bounds = panel.getBoundingClientRect();
  const factor = bounds.width / panel.offsetWidth || zoom;
  const below = topEdge + height - anchor.bottom - 12;
  const above = anchor.top - topEdge - 12;
  const naturalHeight = Math.min(panel.scrollHeight * factor, height - 24);
  const downward = below >= Math.min(naturalHeight,200 * factor) || below >= above;
  const space = Math.max(64,downward ? below - 8 : above - 8);
  panel.style.maxHeight = Math.min(height - 24,space) / factor + 'px';
  const final = panel.getBoundingClientRect();
  const left = Math.max(leftEdge + 12,Math.min(anchor.left,leftEdge + width - final.width - 12));
  const top = downward ? anchor.bottom + 8 : anchor.top - final.height - 8;
  panel.style.left = left / factor + 'px';
  panel.style.top = Math.max(topEdge + 12,Math.min(top,topEdge + height - final.height - 12)) / factor + 'px';
}
function active(index, scroll = true) {
  if (!opened) return;
  const {items,control,panel} = opened;
  if (!items[index] || optionDisabled(items[index].option)) return;
  opened.index = index;
  items.forEach((item,i) => toggleClass(item.element,'is-active',i === index));
  attr(control.button,'aria-activedescendant',items[index].element.id);
  if (scroll) {
    const node = items[index].element;
    if (node.offsetTop < panel.scrollTop + 8) panel.scrollTop = node.offsetTop - 8;
    else if (node.offsetTop + node.offsetHeight > panel.scrollTop + panel.clientHeight - 8) panel.scrollTop = node.offsetTop + node.offsetHeight - panel.clientHeight + 8;
  }
}
function choose(index) {
  if (!opened) return;
  const {control,items} = opened, item = items[index];
  if (!item || optionDisabled(item.option) || control.select.disabled) return;
  const changed = control.select.selectedIndex !== item.option.index;
  control.select.selectedIndex = item.option.index;
  sync(control);
  close(false);
  if (changed) {
    control.select.dispatchEvent(new Event('input',{bubbles:true}));
    control.select.dispatchEvent(new Event('change',{bubbles:true}));
  }
  queueMicrotask(() => { syncAll(); restoreFocus(control); });
}
function open(control) {
  sync(control);
  if (control.select.disabled || control.select.hidden) return;
  if (opened?.control === control) return close();
  close(false);
  const panel = document.createElement('div');
  panel.id = control.id; panel.className = 'garden-select-list';
  panel.setAttribute('role','listbox'); panel.setAttribute('aria-label',fieldName(control.select,control.wrapper));
  panel.setAttribute('popover','manual');
  const items = []; let previousGroup = null;
  for (const option of control.select.options) {
    if (option.hidden) continue;
    const group = option.parentElement?.matches('optgroup') ? option.parentElement : null;
    if (group && group !== previousGroup) {
      const heading = document.createElement('div'); heading.className = 'garden-select-group'; heading.textContent = group.label; heading.setAttribute('role','presentation');panel.append(heading);
    }
    previousGroup = group;
    const item = document.createElement('div');
    item.id = control.id + '-option-' + option.index;
    item.className = 'garden-select-option'; item.setAttribute('role','option');
    item.setAttribute('aria-selected',String(option.selected)); item.setAttribute('aria-disabled',String(!!optionDisabled(option)));
    const text = document.createElement('span'); text.className = 'garden-select-option-label';text.textContent = option.label || option.textContent;
    const mark = document.createElement('span');mark.className='garden-select-check';mark.setAttribute('aria-hidden','true');mark.textContent=option.selected?'✓':'';
    item.append(text,mark); panel.append(item);
    const index = items.length;items.push({option,element:item});
    item.addEventListener('pointerdown',event=>{event.preventDefault();event.stopPropagation();});
    item.addEventListener('pointermove',()=>active(index,false));
    item.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();choose(index);});
  }
  panel.addEventListener('click',event=>event.stopPropagation());
  (control.select.closest('dialog') || document.body).append(panel);
  opened = {control,panel,items,index:-1,search:'',searchAt:0};
  try { if (typeof panel.showPopover === 'function') panel.showPopover(); else panel.dataset.fallback='true'; } catch { panel.dataset.fallback='true'; }
  attr(control.button,'aria-expanded','true');fit();
  const selected = items.findIndex(item=>item.option.selected&&!optionDisabled(item.option));
  const first = items.findIndex(item=>!optionDisabled(item.option));active(selected >= 0 ? selected : first);
}
function keyboard(control,event) {
  const keys=['ArrowDown','ArrowUp','Home','End','Enter',' ','Escape','Tab'];
  if (!keys.includes(event.key) && !(event.key.length===1&&!event.ctrlKey&&!event.altKey&&!event.metaKey)) return;
  if (event.key==='Tab') {if(opened?.control===control)close(false);return;}
  if (event.key==='Escape') {if(opened?.control===control){event.preventDefault();event.stopPropagation();close();}return;}
  event.preventDefault();event.stopPropagation();
  const wasOpen = opened?.control===control;
  if (!wasOpen) open(control);
  if (!opened || opened.control!==control) return;
  const enabled=opened.items.map((item,i)=>optionDisabled(item.option)?-1:i).filter(i=>i>=0);
  if (!enabled.length) return;
  if (event.key==='Home') return active(enabled[0]);
  if (event.key==='End') return active(enabled.at(-1));
  if (event.key==='ArrowDown'||event.key==='ArrowUp') {
    if (!wasOpen) return;
    const at=enabled.indexOf(opened.index),direction=event.key==='ArrowDown'?1:-1;
    return active(enabled[Math.max(0,Math.min(enabled.length-1,at+direction))]);
  }
  if (event.key==='Enter'||event.key===' ') {if(wasOpen)choose(opened.index);return;}
  const now=Date.now();opened.search=now-opened.searchAt<700?opened.search+event.key:event.key;opened.searchAt=now;
  const query=opened.search.toLocaleLowerCase('ru');
  const found=enabled.find(i=>opened.items[i].option.label.toLocaleLowerCase('ru').startsWith(query));
  if(found!=null)active(found);
}
function enhance(select) {
  if (controls.has(select) || !supported(select)) return;
  const wrapper=document.createElement('span');wrapper.className='garden-select';
  const button=document.createElement('button');button.type='button';button.className='garden-select-trigger';
  button.setAttribute('role','combobox');button.setAttribute('aria-haspopup','listbox');button.setAttribute('aria-expanded','false');
  const value=document.createElement('span');value.className='garden-select-value';
  const arrow=document.createElement('span');arrow.className='garden-select-arrow';arrow.setAttribute('aria-hidden','true');arrow.textContent='▾';button.append(value,arrow);
  const id='garden-select-'+(++nextId);button.setAttribute('aria-controls',id);
  const control={select,wrapper,button,value,id};controls.set(select,control);
  select.before(wrapper);wrapper.append(select,button);
  select.classList.add('garden-select-native');select.tabIndex=-1;select.setAttribute('aria-hidden','true');
  select.addEventListener('focus',()=>button.focus({preventScroll:true}));
  select.addEventListener('invalid',()=>{button.focus();attr(button,'aria-invalid','true');});
  button.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();open(control);});
  button.addEventListener('keydown',event=>keyboard(control,event));
  sync(control);
}
export function enhanceSelects(root=document) {
  if (root instanceof HTMLSelectElement) enhance(root);
  root.querySelectorAll?.('select').forEach(enhance);
}
export function initGardenSelects() {
  enhanceSelects();
  if (observer) return;
  let scheduled=false;
  const schedule=()=>{if(!scheduled){scheduled=true;queueMicrotask(()=>{scheduled=false;syncAll();});}};
  observer=new MutationObserver(records=>{
    for(const record of records){
      if(record.target instanceof HTMLSelectElement || record.target instanceof HTMLOptionElement || record.target instanceof HTMLOptGroupElement || record.target instanceof HTMLDetailsElement){schedule();break;}
      if(record.type==='childList'&&([...record.addedNodes].some(node=>node instanceof Element&&(node.matches('select')||node.querySelector('select')))||opened&&!opened.control.select.isConnected)){schedule();break;}
    }
  });
  observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','hidden','selected','label','value','aria-label','aria-labelledby','aria-describedby','aria-invalid','required','multiple','size','open']});
  document.addEventListener('change',event=>{if(event.target instanceof HTMLSelectElement)schedule();},true);
  document.addEventListener('input',event=>{if(event.target instanceof HTMLSelectElement)schedule();},true);
  document.addEventListener('reset',()=>setTimeout(syncAll,0),true);
  document.addEventListener('pointerdown',event=>{if(opened&&!opened.panel.contains(event.target)&&!opened.control.button.contains(event.target))close(false);},true);
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&opened){event.preventDefault();event.stopPropagation();close();}},true);
  document.addEventListener('songs:identity-change',()=>close(false));
  document.addEventListener('songs:layout',()=>{syncAll();fit();});
  document.addEventListener('close',event=>{if(opened&&event.target instanceof HTMLDialogElement&&event.target.contains(opened.control.select))close(false);},true);
  window.addEventListener('resize',fit);
  window.addEventListener('scroll',event=>{if(opened&&event.target!==opened.panel)fit();},true);
  window.visualViewport?.addEventListener('resize',fit);window.visualViewport?.addEventListener('scroll',fit);
}
initGardenSelects();
