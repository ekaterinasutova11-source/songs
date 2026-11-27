import {renderedLyricLines, validateTimings, timingsForTrack, compactTimecode, parseCompactTimecode} from './lyrics.js?v=polish1';
import {variantName} from './parse.js';

// The collapsed dialog stays mounted: scrolling and all unsaved values survive.
export function openTimingEditor({h, song, student, text, player, call, onSaved, toast}) {
  const id = `${student.id}|${song.key}`;
  const existing = [...document.querySelectorAll('.timing-dialog')].find(el => el.dataset.editorId === id);
  if (existing) { existing.reopen(); return; }
  const tracks = song.variants.filter(v => v.kind === 'minus');
  if (!tracks.length) return;
  const playing=player.activeTrackFor?.(student,song);
  const initialBinding=timingsForTrack(song,tracks.some(v=>v.file.name===playing)?playing:null);
  const old = validateTimings(initialBinding, song, text);
  const previews = renderedLyricLines(text);
  const selected = h('select', {class:'field', 'aria-label':'Минус для таймкодов'}, tracks.map(v => h('option', {value:v.file.name}, variantName(v))));
  selected.value = old.track?.file.name || tracks[0].file.name;
  let pending = false, destroyed = false;
  const fields = text.split(/\r?\n/).map((line,index) => {
    if (!line.trim()) return null;
    const saved = old.lines.find(item => item.line === index);
    const initial = saved ? compactTimecode(saved.seconds) : '';
    const input = h('input', {class:'field timing-input', value:initial, placeholder:'0:00:00', 'aria-label':`Время строки ${index+1}`, inputmode:'text'});
    let precise = saved?.seconds;
    input.addEventListener('input', () => { precise = null; updateDraft(); });
    const preview = h('span', {class:'timing-preview lyrics-text'}); preview.innerHTML = previews[index] || '<br>';
    const row = h('div', {class:'timing-row'}, preview, input, h('button', {class:'btn small', onclick:() => {
      const seconds = player.positionFor(student,song,selected.value);
      if (seconds == null) return toast('Включите выбранный минус кнопкой ▶ в этом окне');
      precise = seconds; input.value = compactTimecode(seconds);updateDraft();
    }}, 'Сейчас'));
    return {line:index,text:line,input,row,initial,originalSeconds:saved?.seconds ?? null,seconds:() => precise ?? parseCompactTimecode(input.value),set:value=>{precise=value??null;input.value=value==null?'':compactTimecode(value);},clear:() => {input.value='';precise=null;}};
  }).filter(Boolean);
  const status = h('p', {class:'muted small',role:'status'});
  const miniPlay = h('button', {class:'btn timing-play', 'aria-label':'Включить выбранный минус', onclick:() => player.play(song,tracks.find(v => v.file.name === selected.value),student)}, '▶');
  const seek = h('input', {type:'range',min:0,max:1000,value:0,class:'p-seek','aria-label':'Перемотать минус в редакторе таймкодов',oninput:() => player.seekFor(student,song,selected.value,Number(seek.value)/1000)});
  const clock = h('span', {class:'timing-clock'}, '0:00:00');
  const mini = h('div', {class:'timing-mini'},miniPlay,seek,clock);
  const audio = document.getElementById('song-audio');
  function update() {
    const position = player.positionFor(student,song,selected.value);
    const active = position != null;
    miniPlay.textContent = active && !audio.paused ? 'Ⅱ' : '▶';
    miniPlay.setAttribute('aria-label',active && !audio.paused ? 'Пауза' : 'Включить выбранный минус');
    seek.disabled = !active || !Number.isFinite(audio.duration);
    seek.value = active && audio.duration ? String(position/audio.duration*1000) : '0';
    clock.textContent = compactTimecode(position || 0);
  }
  for (const event of ['timeupdate','play','pause','durationchange','emptied']) audio.addEventListener(event,update);
  const resumeLabel=h('span',{},'Таймкоды');
  const resume = h('button', {class:'timing-resume btn primary', hidden:true,onclick:() => dialog.reopen()},h('span',{'aria-hidden':'true',class:'timing-triangle'},'▶'),resumeLabel);
  const draft=h('span',{class:'timing-draft muted small',hidden:true},'Есть несохранённые правки');
  const dirty = () => fields.some(field => field.input.value!==field.initial || (field.input.value.trim() && field.seconds()!==field.originalSeconds));
  function updateDraft(){draft.hidden=!dirty();resumeLabel.textContent=dirty()?'Таймкоды · черновик':'Таймкоды';}
  function destroy() {
    if (destroyed) return; destroyed = true;
    for (const event of ['timeupdate','play','pause','durationchange','emptied']) audio.removeEventListener(event,update);
    window.removeEventListener('beforeunload',warn); document.removeEventListener('songs:identity-change',destroy);
    dialog.close(); dialog.remove(); resume.remove();
  }
  const warn = event => {if(dirty()){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',warn);
  document.addEventListener('songs:identity-change',destroy,{once:true});
  function collapse() {if(!pending){dialog.close();resume.hidden=false;}}
  const save = h('button', {class:'btn primary',onclick:async () => {
    if(pending)return;
    const lines=[];
    for(const field of fields){
      if(!field.input.value.trim())continue;
      const seconds=field.seconds();
      if(seconds==null){status.textContent='Время: минуты:секунды:сотые, например 1:23:45.';field.input.focus();return;}
      lines.push({line:field.line,text:field.text,seconds});
    }
    const track=tracks.find(v=>v.file.name===selected.value);
    pending=true;save.disabled=true;status.textContent='Сохраняю…';
    try{
      await call('saveTimings',{folder:student.id,song:song.key,track:selected.value,expectedTimings:song.meta.timings??null,expectedTrackTimings:song.meta.timingsByTrack?.[selected.value]??null,timings:lines.length?{
        version:1,track:track.file.name,trackSize:track.file.size,trackModified:track.file.modified,
        lyrics:song.lyrics.name,lyricsModified:song.lyrics.modified,lines,
      }:null});
      destroy();await onSaved();toast('Таймкоды сохранены');
    }catch(error){status.textContent=error.status===409?'Материалы изменились. Черновик оставлен открытым; проверьте текст перед сохранением.':error.message;}
    finally{pending=false;save.disabled=false;}
  }},'Сохранить');
  const content=h('div',{class:'timing-content'},
    h('p',{class:'muted small'},'Перемотайте минус и нажмите «Сейчас» у нужной строки. Время — М:СС:сотые.'),selected,
    old.reason&&h('p',{class:'timing-warning'},old.reason),mini,
    h('div',{class:'timing-fields'},fields.map(field=>field.row)),status);
  const dialog=h('dialog',{class:'archive-dialog timing-dialog','data-editor-id':id},
    h('div',{class:'timing-heading'},h('h2',{},'Таймкоды строк'),draft,h('button',{class:'btn ghost timing-collapse',onclick:collapse,'aria-label':'Свернуть таймкоды, сохранив черновик'},h('span',{'aria-hidden':'true',class:'timing-triangle'},'▼'),'Свернуть')),content,
    h('div',{class:'timing-footer'},h('button',{class:'btn ghost',onclick:()=>{if(!pending&&(!dirty()||confirm('Удалить черновик таймкодов?')))destroy();}},'Отменить'),save));
  dialog.reopen=()=>{if(!dialog.open){resume.hidden=true;dialog.showModal();update();}};
  dialog.addEventListener('cancel',event=>{event.preventDefault();collapse();});
  selected.addEventListener('change',()=>{
    const next=validateTimings(timingsForTrack(song,selected.value),song,text);
    if(dirty()&&!confirm('Сменить минус и открыть его сохранённые таймкоды? Несохранённые правки полей будут сброшены.')){selected.value=selected.dataset.previous;return;}
    const values=new Map(next.lines.map(line=>[line.line,line.seconds]));fields.forEach(field=>{const value=values.get(field.line);field.set(value);field.initial=field.input.value;field.originalSeconds=value??null;});selected.dataset.previous=selected.value;update();updateDraft();
    const track=tracks.find(v=>v.file.name===selected.value);if(track)(player.selectVariant?.(song,track,student)||Promise.resolve()).catch(error=>toast(error.message,'error'));
  });
  selected.dataset.previous=selected.value;
  document.body.append(dialog,resume);dialog.reopen();updateDraft();
  const initial=tracks.find(v=>v.file.name===selected.value);if(initial)(player.selectVariant?.(song,initial,student)||Promise.resolve()).catch(error=>toast(error.message,'error'));
}
