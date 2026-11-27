import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
const source=fs.readFileSync(new URL('../domain-transition.js',import.meta.url),'utf8');
function run(href,values={}){
  const storage=new Map(Object.entries(values));let destination=null,cleaned=null;
  vm.runInNewContext(source,{URL,location:{href,replace:url=>{destination=url;}},localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},history:{replaceState:(_a,_b,url)=>{cleaned=url;}}});
  return {storage,destination,cleaned};
}
test('old private route and query survive transition, only theme and size travel',()=>{
  const result=run('https://135.106.183.211/index.html?from=old#/s/synthetic-key/space/duet',{'songs:theme':'dark','songs:interface-scale':'125','unrelated-secret':'never-copy'});
  const target=new URL(result.destination);
  assert.equal(target.origin,'https://sadzvuka.ru');assert.equal(target.pathname,'/');assert.equal(target.hash,'#/s/synthetic-key/space/duet');assert.equal(target.searchParams.get('from'),'old');assert.equal(target.searchParams.get('__songs_theme'),'dark');assert.equal(target.searchParams.get('__songs_scale'),'125');assert(!target.search.includes('synthetic-key'));assert(!target.href.includes('never-copy'));
});
test('new domain imports device preferences once and removes transfer parameters',()=>{
  const href='https://sadzvuka.ru/?__songs_theme=dark&__songs_scale=125#/s/synthetic-key';
  const first=run(href);assert.equal(first.storage.get('songs:theme'),'dark');assert.equal(first.storage.get('songs:interface-scale'),'125');assert.equal(first.cleaned,'/#/s/synthetic-key');
  const later=run(href,{'songs:theme':'light','songs:interface-scale':'100'});assert.equal(later.storage.get('songs:theme'),'light');assert.equal(later.storage.get('songs:interface-scale'),'100');
});
test('foreign origins never redirect or import, invalid preferences are ignored',()=>{
  assert.equal(run('https://foreign.example/?__songs_theme=dark').destination,null);
  const invalid=run('https://sadzvuka.ru/?__songs_theme=javascript&__songs_scale=999#/s/synthetic-key');assert.equal(invalid.storage.size,0);assert.equal(invalid.cleaned,'/#/s/synthetic-key');
});
