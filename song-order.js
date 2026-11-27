import {call} from './api.js?v=accounts060';
import {orderedSongKeys} from './song-order-model.js?v=design1';

// Reordering changes a personal preference, never the shared song metadata.
export function attachSongOrder(container,{identity,folder,initialOrder=[]}) {
  if(!container||container.dataset.orderAttached==='true')return;
  container.disposeSongOrder?.();
  container.dataset.orderAttached='true';
  const rows=[...container.children].filter(row=>row.dataset.songKey);
  if(!rows.length)return;
  const byKey=new Map(rows.map(row=>[row.dataset.songKey,row]));
  orderedSongKeys([...byKey.keys()],initialOrder).forEach(key=>container.append(byKey.get(key)));
  const status=document.createElement('span');status.className='song-order-status muted small';status.role='status';
  container.after(status);
  let timer,saving=Promise.resolve(),active=null,startY=0,moved=false,disposed=false;
  const keys=()=>[...container.children].filter(row=>row.dataset.songKey).map(row=>row.dataset.songKey);
  const save=()=>{
    const order=keys();
    clearTimeout(timer);status.textContent='Сохраняю порядок…';
    timer=setTimeout(()=>{saving=saving.catch(()=>{}).then(async()=>{
      if(disposed||!container.isConnected)return;
      try{await call('setSongOrder',{folder,order});if(container.isConnected){initialOrder.splice(0,initialOrder.length,...order);status.textContent='Порядок сохранён для вашего аккаунта';}}
      catch{if(container.isConnected)status.textContent='Порядок не сохранился. Проверьте связь и переместите песню ещё раз.';}
    });},0);
  };
  for(const row of rows){
    const title=row.querySelector('.song-name,a,h2,h3')?.textContent?.trim()||'Песня';
    const grip=document.createElement('button');grip.type='button';grip.className='song-order-grip';grip.textContent='⠿';grip.title='Перетащить песню; стрелки вверх и вниз меняют порядок';grip.setAttribute('aria-label','Переместить: '+title);
    const controls=document.createElement('details');controls.className='song-order-actions';
    const summary=document.createElement('summary');summary.textContent='⋮';summary.title='Порядок песни';summary.setAttribute('aria-label','Порядок: '+title);controls.append(summary);
    const menu=document.createElement('div');menu.className='song-order-menu';controls.append(menu);
    for(const [label,direction]of [['Выше',-1],['Ниже',1]]){
      const button=document.createElement('button');button.type='button';button.textContent=label;
      button.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();move(direction);controls.open=false;});menu.append(button);
    }
    const move=direction=>{const sibling=direction<0?row.previousElementSibling:row.nextElementSibling;if(!sibling?.dataset.songKey)return;if(direction<0)sibling.before(row);else sibling.after(row);save();};
    grip.addEventListener('keydown',event=>{if(['ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();event.stopPropagation();if(!event.repeat)move(event.key==='ArrowUp'?-1:1);grip.focus();}});
    grip.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();});
    controls.addEventListener('click',event=>event.stopPropagation());
    // Capture on the stable list, since moving the grip's row releases capture
    // in Chromium when the captured element itself is reparented.
    grip.addEventListener('pointerdown',event=>{if(event.button!==0)return;event.preventDefault();event.stopPropagation();active=row;startY=event.clientY;moved=false;container.setPointerCapture(event.pointerId);row.classList.add('is-reordering');});
    row.prepend(grip);row.append(controls);
  }
  const drag=event=>{if(!active||!container.hasPointerCapture(event.pointerId))return;if(Math.abs(event.clientY-startY)<5&&!moved)return;moved=true;const target=rows.find(other=>{if(other===active)return false;const r=other.getBoundingClientRect();return event.clientY>=r.top&&event.clientY<=r.bottom;});if(!target)return;const r=target.getBoundingClientRect();if(event.clientY<r.top+r.height/2)target.before(active);else target.after(active);};
  const release=()=>{if(!active)return;active.classList.remove('is-reordering');active=null;if(moved)save();};
  container.addEventListener('pointermove',drag);container.addEventListener('pointerup',release);container.addEventListener('pointercancel',release);
  const dispose=()=>{disposed=true;clearTimeout(timer);status.remove();container.removeEventListener('pointermove',drag);container.removeEventListener('pointerup',release);container.removeEventListener('pointercancel',release);};
  container.disposeSongOrder=dispose;
  document.addEventListener('songs:identity-change',dispose,{once:true});
}
