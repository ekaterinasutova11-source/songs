// Read-only live checks. Reports contain aggregate counts, never links or keys.
import fs from 'node:fs';
const base=process.env.SONGS_VERIFY_BASE || 'https://sadzvuka.ru';
const teacher=fs.readFileSync('secrets/teacher.env','utf8').match(/^TEACHER_KEY=(.*)$/m)[1].trim();
async function call(key,action='library',params={}) {
  await new Promise(resolve=>setTimeout(resolve,120));
  const r=await fetch(base+'/api',{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({action,key,...params}),signal:AbortSignal.timeout(30000)});
  let data;try{data=await r.json();}catch{throw new Error(`Non-JSON API response (${r.status})`);}
  return {status:r.status,data};
}
const library=(await call(teacher)).data;
const plan=JSON.parse(fs.readFileSync('secrets/space-memberships/plan.json'));
const individuals=[...new Set(plan.flatMap(s=>s.members))];
let forbiddenReads=0,groupMediaReads=0,groupBearerDenials=0;
const same=(a,b)=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
for(const id of individuals) {
  const own=library.students.find(s=>s.id===id);
  const result=await call(own.key,'library',{includeSpaces:true});
  const expected=[id,...plan.filter(p=>p.members.includes(id)).map(p=>p.folder)];
  if(result.status!==200 || result.data.ownId!==id || !same(result.data.students.map(s=>s.id),expected) || result.data.students.some(s=>'key' in s || 'members' in s)) throw new Error('Shared library isolation failed');
  if((await call(own.key)).data.students.length!==1)throw new Error('Legacy library contract changed');
  for(const peer of individuals.filter(p=>p!==id)) {
    const denied=await call(own.key,'url',{folder:peer,name:'permission-probe.txt'});
    if(denied.status!==403)throw new Error('Peer folder was accessible');forbiddenReads++;
  }
  const group=plan.find(p=>p.members.includes(id));
  const folder=library.students.find(s=>s.id===group.folder);
  const file=folder.files.find(f=>/\.(mp3|wav|m4a|ogg)$/i.test(f.name));
  if(file){
    const ticket=await call(own.key,'url',{folder:folder.id,name:file.name});
    if(ticket.status!==200)throw new Error('Shared media ticket failed');
    const bytes=await fetch(ticket.data.href,{headers:{Range:'bytes=0-31'},signal:AbortSignal.timeout(15000)});
    if(bytes.status!==206 || (await bytes.arrayBuffer()).byteLength!==32)throw new Error('Shared media range failed');groupMediaReads++;
  }
}
for(const item of plan){
  const group=library.students.find(s=>s.id===item.folder);
  for(const [action,params] of [['library',{includeSpaces:true}],['url',{folder:group.id,name:group.files[0]?.name || 'permission-probe.txt'}],['getPreferences',{}]]) {
    const legacy=await call(group.key,action,params);
    if(legacy.status!==403 || legacy.data.code!=='PERSONAL_ACCESS_REQUIRED' || legacy.data.spaceId!==group.id || !same(Object.keys(legacy.data),['error','code','spaceId']))throw new Error('Legacy group link did not require personal access');
    groupBearerDenials++;
  }
}
const report={checkedAt:new Date().toISOString(),groups:plan.length,memberships:plan.reduce((n,s)=>n+s.members.length,0),personalAccountsChecked:individuals.length,forbiddenPeerReads:forbiddenReads,sharedRangeReads:groupMediaReads,groupBearerDenials,legacyGroupLinksRequirePersonalAccess:true,writesPerformed:false};
fs.writeFileSync('outputs/shared-spaces-verification.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
