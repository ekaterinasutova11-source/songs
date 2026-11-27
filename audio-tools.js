// Processing is explicit; merely opening a setting never starts a server job.
export function attachAudioTools({h, bar, audio, call, current, replaceSource, role, onPublished, toast}) {
  const speedControl=bar.querySelector('.p-speed-control'),reset=bar.querySelector('.p-speed-reset');
  const extra=bar.querySelector('.p-extra'),trigger=bar.querySelector('.p-more');
  const pitchButton=h('button',{class:'audio-tool-button',type:'button','aria-expanded':'false'},'Высота');
  const speedButton=h('button',{class:'audio-tool-button',type:'button','aria-expanded':'false'},'Скорость');
  const status=h('p',{class:'muted small',role:'status'});
  const value=h('output',{},'0');
  const pitch=h('input',{type:'range',min:-12,max:12,step:1,value:0,'aria-label':'Высота в полутонах',oninput:()=>{value.textContent=label(Number(pitch.value));}});
  const nudgePitch=amount=>{pitch.value=String(Math.max(-12,Math.min(12,Number(pitch.value)+amount)));pitch.dispatchEvent(new Event('input',{bubbles:true}));};
  const speed=bar.querySelector('.p-speed');
  const nudgeSpeed=amount=>{speed.value=String(Math.max(.5,Math.min(1.5,Math.round((Number(speed.value)+amount)*100)/100)));speed.dispatchEvent(new Event('input',{bubbles:true}));};
  const label=n=>n>0?`+${n}`:String(n);
  let workingJob=null,owner=null;
  const apply=h('button',{class:'btn primary small',onclick:()=>process('preview')},'Послушать');
  const download=h('button',{class:'btn small',onclick:()=>process('download')},'↓ Скачать версию');
  const publish=h('button',{class:'btn small',onclick:()=>process('publish')},'Добавить в пространство');
  const speedDownload=h('button',{class:'btn small',onclick:()=>process('download')},'↓ Скачать версию');
  const speedPublish=h('button',{class:'btn small',onclick:()=>process('publish')},'Добавить в пространство');
  const processingButtons=[apply,download,publish,speedDownload,speedPublish];
  const pitchPanel=h('section',{class:'audio-tool-panel',hidden:true,'aria-label':'Высота записи'},
    h('div',{class:'audio-tool-heading'},h('strong',{},'Высота'),h('span',{class:'muted small'},'полутонов')),
    h('div',{class:'audio-value-stepper'},h('button',{class:'btn',type:'button','aria-label':'Ниже на полутон',onclick:()=>nudgePitch(-1)},'−'),value,h('button',{class:'btn',type:'button','aria-label':'Выше на полутон',onclick:()=>nudgePitch(1)},'+')),
    pitch,h('div',{class:'range-scale','aria-hidden':'true'},h('span',{},'−12'),h('span',{},'0'),h('span',{},'+12')),
    h('div',{class:'audio-tool-actions'},apply,h('button',{class:'btn small ghost',onclick:()=>{pitch.value='0';value.textContent='0';process('preview');}},'Оригинал')),
    h('div',{class:'audio-tool-actions'},download,publish),h('p',{class:'muted small'},'Исходная запись сохраняется. Обработка занимает некоторое время.'));
  const speedPanel=h('section',{class:'audio-tool-panel',hidden:true,'aria-label':'Скорость записи'},h('strong',{},'Скорость'),
    h('div',{class:'audio-speed-stepper'},h('button',{class:'btn',type:'button','aria-label':'Медленнее на 0.05',onclick:()=>nudgeSpeed(-.05)},'−'),speedControl,h('button',{class:'btn',type:'button','aria-label':'Быстрее на 0.05',onclick:()=>nudgeSpeed(.05)},'+')),
    h('div',{class:'range-scale','aria-hidden':'true'},h('span',{},'0.5×'),h('span',{},'1×'),h('span',{},'1.5×')),reset,
    h('div',{class:'audio-tool-actions'},speedDownload,speedPublish));
  const sourceDownload=bar.querySelector('.p-dl');
  sourceDownload.textContent='↓ Скачать исходную запись';sourceDownload.setAttribute('aria-label','Скачать исходную запись');
  const settingsNote=h('p',{class:'audio-settings-note muted small'},'Версия: высота 0 полутонов · скорость 1×');
  const describe=()=>{settingsNote.textContent=`Версия: высота ${label(Number(pitch.value))} полутонов · скорость ${Number(audio.playbackRate.toFixed(2))}×`;};
  pitch.addEventListener('input',describe);audio.addEventListener('ratechange',describe);
  const menu=h('section',{class:'player-track-tools',hidden:true,'aria-label':'Работа с треком'},
    h('div',{class:'audio-tool-heading'},h('strong',{},'Работа с треком'),h('button',{class:'link-btn',type:'button',title:'Закрыть настройки','aria-label':'Закрыть настройки',onclick:close},'×')),
    h('div',{class:'audio-tool-tabs',role:'group','aria-label':'Инструменты записи'},pitchButton,speedButton),pitchPanel,speedPanel,status,
    settingsNote,h('div',{class:'audio-tool-download'},sourceDownload));
  bar.append(menu);extra.hidden=true;
  function fitMenu(){
    if(menu.hidden)return;
    const factor=(Number(document.documentElement.dataset.interfaceScale)||100)/100;
    const viewport=window.visualViewport, left=(viewport?.offsetLeft||0)+8,right=(viewport?.offsetLeft||0)+(viewport?.width||innerWidth)-8;
    const header=document.querySelector('header'), headerBottom=header?.getBoundingClientRect().bottom||0;
    const top=Math.max((viewport?.offsetTop||0)+8,headerBottom+8), viewportBottom=(viewport?.offsetTop||0)+(viewport?.height||innerHeight)-8;
    const playerTop=bar.getBoundingClientRect().top-8;
    const bottom=playerTop-top>=150?Math.min(playerTop,viewportBottom):viewportBottom;
    Object.assign(menu.style,{position:'fixed',right:'auto',bottom:'auto',width:`${Math.min(380,(right-left)/factor)}px`,maxHeight:`${Math.max(60,bottom-top)/factor}px`,overflowY:'auto'});
    const box=menu.getBoundingClientRect(),anchor=trigger.getBoundingClientRect();
    menu.style.left=`${Math.max(left,Math.min(right-box.width,anchor.right-box.width))/factor}px`;
    menu.style.top=`${Math.max(top,bottom-box.height)/factor}px`;
  }
  function select(panel,button,other,otherButton){panel.hidden=false;button.setAttribute('aria-expanded','true');other.hidden=true;otherButton.setAttribute('aria-expanded','false');publish.hidden=speedPublish.hidden=role()!=='teacher';fitMenu();}
  pitchButton.onclick=()=>select(pitchPanel,pitchButton,speedPanel,speedButton);
  speedButton.onclick=()=>select(speedPanel,speedButton,pitchPanel,pitchButton);
  function close(){menu.hidden=true;trigger?.setAttribute('aria-expanded','false');}
  function toggle(){const open=menu.hidden;menu.hidden=!open;trigger?.setAttribute('aria-expanded',String(open));if(open){select(pitchPanel,pitchButton,speedPanel,speedButton);}}
  document.addEventListener('pointerdown',event=>{if(!menu.hidden&&!menu.contains(event.target)&&!trigger?.contains(event.target))close();});
  document.addEventListener('keydown',event=>{if(event.key==='Escape')close();});
  document.addEventListener('songs:identity-change',close);
  window.addEventListener('resize',fitMenu);
  window.visualViewport?.addEventListener('resize',fitMenu);
  document.addEventListener('songs:layout',fitMenu);
  new ResizeObserver(()=>{if(!menu.hidden)fitMenu();}).observe(bar);
  function sync(){const selected=current();if(selected!==owner){owner=selected;processingButtons.forEach(button=>button.disabled=false);pitch.value='0';value.textContent='0';describe();status.textContent='';pitchPanel.hidden=speedPanel.hidden=true;pitchButton.setAttribute('aria-expanded','false');speedButton.setAttribute('aria-expanded','false');close();}}
  async function process(mode){
    const selected=current();if(!selected?.url)return;
    if(workingJob?.selected===selected)return;
    const semitones=Number(pitch.value),speed=mode==='preview'?1:audio.playbackRate;
    const job={selected};workingJob=job;processingButtons.forEach(button=>button.disabled=true);status.textContent='Готовлю версию…';
    try{
      let result;
      if(mode==='preview'&&semitones===0)result={href:selected.originalUrl||selected.url};
      else result=await call('renderAudio',{folder:selected.student.id,name:selected.v.file.name,semitones,speed,publish:mode==='publish'});
      if(selected!==current())return;
      if(mode==='preview'){
        await replaceSource(selected,result.href);status.textContent=`Высота ${label(semitones)} полутонов`;
      }else if(mode==='publish'){
        status.textContent='Версия добавлена';await onPublished();toast('Версия добавлена в пространство');
      }else{
        const response=await fetch(result.href);if(!response.ok)throw new Error('Не удалось скачать готовую версию');
        const bytes=await response.blob();if(selected!==current())return;
        const url=URL.createObjectURL(bytes);
        const a=h('a',{href:url,download:(result.name||`${selected.song.title} — ${selected.student.name} (${label(semitones)}).mp3`).replace(/[\\/:*?"<>|]/g,'_')});a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);status.textContent='Скачано';
      }
    }catch(error){if(selected===current())status.textContent=error.message;}
    finally{if(workingJob===job){workingJob=null;if(selected===current())processingButtons.forEach(button=>button.disabled=false);}}
  }
  return {sync,toggle,close};
}
