import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRoute, studentPath, songPath, selectStudentSpace, canEditSpace, rememberPersonalAccount} from '../navigation.js';

test('existing pupil and teacher links still open the repertoire', () => {
  assert.deepEqual(parseRoute('#/s/abcdefgh1234'),{mode:'s',key:'abcdefgh1234',folder:null,song:null});
  assert.equal(parseRoute('#/t/abcdefgh1234/s/594%3Afolder').folder,'594:folder');
});
test('song pages round trip Unicode, slashes and punctuation for both roles', () => {
  const song='Песня / summer #1 ? + любовь';
  for(const role of ['teacher','student']) {
    const route=parseRoute(songPath(role,'abcdefgh1234','594:folder',song));
    assert.equal(route.song,song);
    assert.equal(route.folder,role==='teacher'?'594:folder':null);
    assert.equal(parseRoute(studentPath(role,'abcdefgh1234','594:folder')).song,null);
  }
});
test('malformed and foreign-folder pupil routes are rejected without throwing', () => {
  for(const hash of ['#/s/abcdefgh1234/song/%E0%A4','#/s/abcdefgh1234/s/other','#/s/short','#/t/abcdefgh1234/s/%ZZ'])
    assert.equal(parseRoute(hash),null);
});
test('teacher archive has a reloadable route without changing existing pupil links',()=>{
  assert.deepEqual(parseRoute('#/t/abcdefgh1234/archive'),{mode:'t',key:'abcdefgh1234',folder:null,song:null,archive:true});
  assert.equal(parseRoute('#/s/abcdefgh1234/archive'),null);
  assert.equal(parseRoute('#/t/short/archive'),null);
});

test('personal links stay unchanged while shared space songs round trip', () => {
  const own = 'individual:id', group = 'дуэт / лето', key = 'abcdefgh1234';
  assert.equal(studentPath('student', key, own, own), `#/s/${key}`);
  assert.equal(songPath('student', key, own, 'Песня', own), `#/s/${key}/song/${encodeURIComponent('Песня')}`);
  assert.deepEqual(parseRoute(songPath('student', key, group, 'Песня / 1', own)),
    {mode: 's', key, folder: group, song: 'Песня / 1'});
  assert.equal(parseRoute('#/s/abcdefgh1234/space/%ZZ'), null);
  assert.equal(parseRoute('#/t/abcdefgh1234/space/duet'), null);
});

test('a route selects only an authorized returned space, never another pupil or first group', () => {
  const own = {id: 'own', kind: 'individual'}, group = {id: 'group', kind: 'duet'};
  const spaces = [group, own];
  assert.equal(selectStudentSpace(spaces, 'own'), own);
  assert.equal(selectStudentSpace(spaces, 'own', 'group'), group);
  assert.equal(selectStudentSpace(spaces, 'own', 'other-personal'), null);
  assert.equal(selectStudentSpace([group], 'own'), null);
});

test('group members get no editing controls, own personal editing remains', () => {
  const own = {id: 'own', kind: 'individual'}, group = {id: 'group', kind: 'ensemble'};
  assert.equal(canEditSpace('student', 'own', own), true);
  assert.equal(canEditSpace('student', 'own', group), false);
  assert.equal(canEditSpace('student', 'group', group), false);
  assert.equal(canEditSpace('student', 'other', own), false);
  assert.equal(canEditSpace('teacher', null, group), true);
});

test('personal account history preserves separate identities without merging spaces',()=>{
  const first={key:'personal-key-one',ownId:'one',name:'First'};
  const second={key:'personal-key-two',ownId:'two',name:'Second'};
  let saved=rememberPersonalAccount([],first);saved=rememberPersonalAccount(saved,second);
  assert.deepEqual(saved,[second,first]);
  assert.deepEqual(rememberPersonalAccount(saved,{...first,name:'Updated'}),[{...first,name:'Updated'},second]);
  assert.deepEqual(rememberPersonalAccount(saved,{key:'legacy-group'}),saved);
  assert.deepEqual(rememberPersonalAccount('corrupt',null),[]);
});

test('keyless account/settings/invite/space routes preserve songs and never serialize account marker',()=>{
 const marker='@account:fixture';
 assert.equal(studentPath('teacher',marker,'folder',null,'pretty-space'),'#/space/pretty-space');
 const p=songPath('student',marker,'two','Текст / 1','one','alias-two');assert.equal(p.includes(marker),false);assert.deepEqual(parseRoute(p),{mode:'a',key:null,folder:'alias-two',song:'Текст / 1'});
 assert.equal(parseRoute('#/account/settings').view,'settings');assert.equal(parseRoute('#/account/access').view,'access');assert.equal(parseRoute('#/account/archive').archive,true);
 assert.equal(parseRoute('#/invite/fixture-code-123456').invitationCode,'fixture-code-123456');assert.equal(parseRoute('#/space/%ZZ'),null);
 assert.equal(canEditSpace('student','one',{id:'two',kind:'individual'},['one','two']),true);assert.equal(canEditSpace('student','one',{id:'g',kind:'duet'},['one','two']),false);
});
