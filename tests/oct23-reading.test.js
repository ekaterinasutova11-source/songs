import test from 'node:test';
import assert from 'node:assert/strict';
import {compactTimecode,parseCompactTimecode,parseTimecode,renderedLyricLines} from '../lyrics.js';
import {groupSongs} from '../parse.js';
import {studentPath,songPath,parseRoute,selectStudentSpace} from '../navigation.js';
import {metronomeGain} from '../metronome.js';

test('compact timecodes round over minute boundaries and preserve legacy parser',()=>{
  assert.equal(compactTimecode(59.999),'1:00:00');
  assert.equal(compactTimecode(86.098),'1:26:10');
  assert.equal(parseCompactTimecode('1:26:1'),86.1);
  assert.equal(parseCompactTimecode('1:26:09'),86.09);
  assert.equal(parseCompactTimecode('1:26.098'),86.098);
  assert.equal(parseTimecode('1:26:09'),5169);
  for(const value of ['1:60:00','0:00:999','x','1441:00:00'])assert.equal(parseCompactTimecode(value),null);
});
test('timing line rendering closes each line while retaining cross-line nested styles',()=>{
  const text='[red]**Первая\n__Вторая__\nТретья**[/red]';
  const lines=renderedLyricLines(text);
  assert.equal(lines.length,3);
  assert(lines.every(line=>line.includes('class="c-red"')&&line.includes('<b>')));
  assert.match(lines[1],/<u>.*Вторая.*<\/u>/);
  assert(lines.every(line=>!line.includes('[/red]')));
});
test('PDF documents join the matching song and document-only songs remain visible',()=>{
  const songs=groupSongs([{name:'Песня -.mp3'},{name:'Песня.pdf'},{name:'Песня (Ноты).pdf'},{name:'Упражнение.pdf'}]);
  const song=songs.find(s=>s.key==='песня');
  assert.equal(song.variants.length,1);assert.equal(song.pdfs.length,2);
  assert.equal(songs.find(s=>s.key==='упражнение').pdfs.length,1);
});
test('old IDs and all historical aliases select only already-authorized spaces',()=>{
  const spaces=[{id:'immutable',alias:'duet-new-a1',aliases:['duet-old-a1']}];
  for(const target of ['immutable','duet-new-a1','duet-old-a1'])assert.equal(selectStudentSpace(spaces,'own',target),spaces[0]);
  assert.equal(selectStudentSpace(spaces,'own','foreign'),null);
  const link=songPath('student','fake-key123','immutable','Песня','own',spaces[0].alias);
  assert.equal(parseRoute(link).folder,'duet-new-a1');
  assert.equal(studentPath('student','fake-key123','own','own'),'#/s/fake-key123');
});
test('metronome retains the quiet half and increases the available loud end continuously',()=>{
  assert.equal(metronomeGain(0),0);assert.equal(metronomeGain(.25),.25);assert.equal(metronomeGain(.5),.5);
  assert.equal(metronomeGain(1),3);
  for(let i=1;i<=100;i++)assert(metronomeGain(i/100)>=metronomeGain((i-1)/100));
});
