// Additive per-track metadata. Legacy `timings` remains a supported primary view.
export function timingForTrack(entry, name) {
  return entry?.timingsByTrack?.[name] ?? (entry?.timings?.track===name?entry.timings:null);
}
export function renameTrackMetadata(entry, changes, files=[]) {
  const mapped=name=>changes.find(([before])=>before===name)?.[1]??name;
  for(const field of ['tempo','tonality','audioVersions','timingsByTrack'])if(entry[field]){
    for(const [before,after]of changes)if(before!==after&&Object.hasOwn(entry[field],before)){entry[field][after]=entry[field][before];delete entry[field][before];}
  }
  for(const timings of [entry.timings,...Object.values(entry.timingsByTrack??{})])if(timings){
    timings.track=mapped(timings.track);timings.lyrics=mapped(timings.lyrics);
    const track=files.find(file=>file.name===timings.track),lyrics=files.find(file=>file.name===timings.lyrics);
    if(track){timings.trackSize=track.size;timings.trackModified=track.modified;}
    if(lyrics)timings.lyricsModified=lyrics.modified;
  }
  for(const version of Object.values(entry.audioVersions??{})){version.sourceTrack=mapped(version.sourceTrack);version.rootTrack=mapped(version.rootTrack);}
}
export function removeTrackMetadata(entry, name) {
  for(const field of ['tempo','tonality','audioVersions','timingsByTrack'])if(entry[field])delete entry[field][name];
  if(entry.timings?.track===name)delete entry.timings;
  if(entry.timings?.lyrics===name)delete entry.timings;
  for(const [track,timings]of Object.entries(entry.timingsByTrack??{}))if(timings.lyrics===name)delete entry.timingsByTrack[track];
}
export function inheritTrackMetadata(entry, source, target, settings, lyrics) {
  const previous=entry.audioVersions?.[source.name];
  const semitones=(previous?.semitones??0)+settings.semitones,speed=(previous?.speed??1)*settings.speed;
  entry.audioVersions??={};
  entry.audioVersions[target.name]={sourceTrack:source.name,rootTrack:previous?.rootTrack??source.name,semitones,speed:Math.round(speed*1000000)/1000000};
  const sourceTiming=timingForTrack(entry,source.name);
  if(sourceTiming&&sourceTiming.trackSize===source.size&&sourceTiming.trackModified===source.modified&&
      lyrics&&sourceTiming.lyrics===lyrics.name&&sourceTiming.lyricsModified===lyrics.modified){
    entry.timingsByTrack??={};
    if(entry.timings)entry.timingsByTrack[entry.timings.track]??=entry.timings;
    entry.timingsByTrack[target.name]={...sourceTiming,track:target.name,trackSize:target.size,trackModified:target.modified,
      lines:sourceTiming.lines.map(line=>({...line,seconds:settings.speed===1?line.seconds:Math.round(line.seconds/settings.speed*1000)/1000}))};
  }
  if(entry.tempo?.[source.name]){
    const old=entry.tempo[source.name];
    entry.tempo[target.name]={...old,bpm:Math.round(old.bpm*settings.speed*1000)/1000,offset:Math.round((old.offset??0)/settings.speed*1000)/1000};
    if(typeof old.beats==='string'){
      let absolute=0,previousScaled=0;
      entry.tempo[target.name].beats=old.beats.split(',').map(value=>{
        absolute+=Number(value);const scaled=Math.round(absolute/settings.speed),delta=scaled-previousScaled;previousScaled=scaled;return delta;
      }).join(',');
    }
  }
  if(entry.tonality?.[source.name]){
    const old=entry.tonality[source.name];entry.tonality??={};
    entry.tonality[target.name]={...old,tonic:((old.tonic+settings.semitones)%12+12)%12};
  }
}
