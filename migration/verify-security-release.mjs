// Private baseline; only aggregate results go to stdout. Never print API errors
// containing response bodies or access links.
import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
const directory=path.resolve('secrets/security-release-2026-10-24');
fs.mkdirSync(directory,{recursive:true,mode:0o700});
const key=fs.readFileSync('secrets/teacher.env','utf8').match(/^TEACHER_KEY=(.*)$/m)?.[1].trim();
async function api(key,action='library',params={}) {
 const response=await fetch('https://sadzvuka.ru/api',{method:'POST',headers:{'content-type':'text/plain'},body:JSON.stringify({key,action,...params}),signal:AbortSignal.timeout(30000)});
 let data;try{data=await response.json();}catch{throw new Error('Invalid API response');}return {status:response.status,data};
}
const result=await api(key);if(result.status!==200)throw new Error('Teacher library unavailable');
const beforePath=path.join(directory,'library-before.json');
if(process.argv.includes('--baseline')) {
 fs.writeFileSync(beforePath,JSON.stringify(result.data),{flag:'wx',mode:0o600});
 console.log(JSON.stringify({baselineSaved:true,spaces:result.data.students.length}));
} else {
 const before=JSON.parse(fs.readFileSync(beforePath)), after=result.data;
 let files=0, individualLinks=0, sharedLinks=0, ranges=0;
 for(const previous of before.students) {
  const current=after.students.find(s=>s.id===previous.id);
  if(!current||current.key!==previous.key||!isDeepStrictEqual(current.files,previous.files)||!isDeepStrictEqual(current.meta,previous.meta))throw new Error('Library changed: inspect private baseline before proceeding');
  files+=current.files.length;
  const own=await api(current.key);if(current.archivedAt){if(own.status!==403)throw new Error('Archived key was accepted');continue;}
  if(current.kind!=='individual'){
   if(own.status!==403||own.data.code!=='PERSONAL_ACCESS_REQUIRED'||own.data.spaceId!==current.id)throw new Error('Shared link did not require personal authorization');
   sharedLinks++;continue;
  }
  if(own.status!==200||own.data.role!=='student'||own.data.students?.length!==1||own.data.students[0].id!==current.id)throw new Error('Existing link failed');
  individualLinks++;
  const audio=current.files.find(f=>/\.(mp3|wav|m4a|ogg|flac)$/i.test(f.name));
  if(audio&&ranges<4){const media=await api(current.key,'url',{folder:current.id,name:audio.name});if(media.status!==200)throw new Error('Media ticket failed');const response=await fetch(media.data.href,{headers:{range:'bytes=0-31'},signal:AbortSignal.timeout(15000)});if(response.status!==206||(await response.arrayBuffer()).byteLength!==32)throw new Error('Media Range failed');ranges++;}
 }
 fs.writeFileSync(path.join(directory,'library-after.json'),JSON.stringify(after),{mode:0o600});
 const report={spaces:after.students.length,files,originalIdsAndKeysPreserved:true,filesAndMetadataUnchanged:true,individualLinks,sharedLinksRequirePersonalAccess:sharedLinks,mediaRanges:ranges};
 fs.mkdirSync('outputs/security-release-2026-10-24',{recursive:true});fs.writeFileSync('outputs/security-release-2026-10-24/library-verification.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}
