export const NOTE_NAMES = ['До','До♯','Ре','Ми♭','Ми','Фа','Фа♯','Соль','Ля♭','Ля','Си♭','Си'];
const validKey=key=>key&&Number.isInteger(key.tonic)&&key.tonic>=0&&key.tonic<12&&['major','minor'].includes(key.mode);
// Bare legacy entries in meta.tonality were written only by the manual key
// editor. Respect explicit modern flags; cached automatic guesses are not a
// confirmation, even when they happen to contain a valid tonic and mode.
const isConfirmed=key=>validKey(key)&&key.confirmed!==false&&key.manual!==false&&key.auto!==true&&key.source!=='auto'
  &&(key.confirmed===true||key.manual===true||key.confirmed==null&&key.manual==null&&key.uncertain!==true);
export function confirmedTonality(song,name) {
  const meta=song.meta||{},key=meta.tonality?.[name];
  if(isConfirmed(key))return key;
  // An explicit unconfirmed entry wins over inherited metadata.
  if(key)return null;
  const version=meta.audioVersions?.[name],root=version&&meta.tonality?.[version.rootTrack];
  if(!isConfirmed(root)||!Number.isFinite(version.semitones))return null;
  return {...root,tonic:((root.tonic+version.semitones)%12+12)%12};
}
export const tonalityLabel=key=>validKey(key)?`${NOTE_NAMES[key.tonic]} ${key.mode==='major'?'мажор':'минор'}`:'';
export function trackDescription(song, name, analysis = null) {
  const meta=song.meta||{}, version=meta.audioVersions?.[name];
  const confirmed=confirmedTonality(song,name);
  let key=confirmed||meta.tonality?.[name];
  if(!key && version && meta.tonality?.[version.rootTrack]) {
    const root=meta.tonality[version.rootTrack];
    key={...root,tonic:((root.tonic+version.semitones)%12+12)%12};
  }
  const manual=!!confirmed;key ||= analysis?.musicalKey ?? analysis?.tonality;
  const parts=[];
  if(key && Number.isInteger(key.tonic) && NOTE_NAMES[key.tonic] && ['major','minor'].includes(key.mode))
    parts.push(`${tonalityLabel(key)}${manual?'':key.uncertain?' · авто, проверьте':' · авто'}`);
  // Tempo metadata from earlier versions is preserved, but songs no longer
  // expose BPM or an audio-linked metronome. The independent
  // practice instrument has tempo controls.
  parts.push(version ? `${version.semitones>0?'+':''}${version.semitones} пт${version.speed!==1?` · ${version.speed}×`:''} от оригинала` : 'оригинал');
  if(analysis?.analysisComplete===false)parts.push('анализ фрагмента');
  return parts.join(' · ');
}

