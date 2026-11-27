// One shared tooltip surface; native title bubbles never stack with it.
let pending=null,active=null,nextId=0;
function migrate(root){
  const nodes=root instanceof Element?[...(root.hasAttribute('title')?[root]:[]),...root.querySelectorAll('[title]')]:[...root.querySelectorAll('[title]')];
  for(const node of nodes){const text=node.getAttribute('title');if(!text)continue;node.setAttribute('data-tooltip',text);if(node.matches('button,a,input,select,summary,[role=button]')&&!node.hasAttribute('aria-label')&&!node.textContent.trim())node.setAttribute('aria-label',text);node.removeAttribute('title');}
}
function hide(){
  clearTimeout(pending);pending=null;if(!active)return;
  const {anchor,tip,describedby}=active;active=null;
  if(describedby)anchor.setAttribute('aria-describedby',describedby);else anchor.removeAttribute('aria-describedby');
  try{tip.hidePopover?.();}catch{}tip.remove();
}
function show(anchor){
  hide();if(!anchor.isConnected||anchor.getAttribute('aria-expanded')==='true'||!anchor.getAttribute('data-tooltip'))return;
  const tip=document.createElement('div');tip.className='site-tooltip';tip.id='site-tooltip-'+(++nextId);tip.setAttribute('role','tooltip');tip.setAttribute('popover','manual');tip.textContent=anchor.getAttribute('data-tooltip');
  (anchor.closest('dialog')||document.body).append(tip);
  try{if(tip.showPopover)tip.showPopover();else tip.dataset.fallback='true';}catch{tip.dataset.fallback='true';}
  const factor=Number(document.documentElement.dataset.interfaceScale||100)/100;
  tip.style.maxWidth=Math.min(320,(innerWidth-24)/factor)+'px';
  const r=anchor.getBoundingClientRect(),t=tip.getBoundingClientRect(),effective=t.width/tip.offsetWidth||factor;
  const top=r.top-t.height-8>=8?r.top-t.height-8:r.bottom+8;
  tip.style.left=Math.max(8,Math.min(r.left+r.width/2-t.width/2,innerWidth-t.width-8))/effective+'px';
  tip.style.top=Math.max(8,Math.min(top,innerHeight-t.height-8))/effective+'px';
  const describedby=anchor.getAttribute('aria-describedby');anchor.setAttribute('aria-describedby',[describedby,tip.id].filter(Boolean).join(' '));active={anchor,tip,describedby};
}
migrate(document);
new MutationObserver(records=>{for(const record of records){if(record.type==='attributes'){if(record.target.hasAttribute('title'))migrate(record.target);}else for(const node of record.addedNodes)if(node instanceof Element)migrate(node);}}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['title']});
document.addEventListener('pointerover',event=>{
  if(event.pointerType&&event.pointerType!=='mouse')return;
  const anchor=event.target.closest?.('[data-tooltip]');if(!anchor||anchor.contains(event.relatedTarget))return;
  hide();pending=setTimeout(()=>show(anchor),450);
});
document.addEventListener('pointerout',event=>{const anchor=event.target.closest?.('[data-tooltip]');if(anchor&&!anchor.contains(event.relatedTarget))hide();});
document.addEventListener('focusin',event=>{const anchor=event.target.closest?.('[data-tooltip]');if(anchor?.matches(':focus-visible'))show(anchor);});
document.addEventListener('focusout',hide);
document.addEventListener('pointerdown',hide,true);
document.addEventListener('keydown',hide,true);
document.addEventListener('songs:identity-change',hide);
window.addEventListener('scroll',hide,true);window.addEventListener('resize',hide);
