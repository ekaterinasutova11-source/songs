// Synthetic materials only; supports checking the published frontend without writes.
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const {chromium}=createRequire('C:/Users/Ekaterina/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json')('playwright');
const published=process.argv.includes('--published'),out=path.resolve('outputs/design-release');fs.mkdirSync(out,{recursive:true});
const server=http.createServer(async(req,res)=>{try{const name=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html';if(!/^[\w./-]+$/.test(name)||name.includes('..'))throw Error();const data=published?Buffer.from(await(await fetch('https://sadzvuka.ru/'+name)).arrayBuffer()):fs.readFileSync(name);res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.html')?'text/html':'application/octet-stream');res.end(data);}catch{res.writeHead(404).end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const wav=Buffer.alloc(44+16000*16*2);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
const text='[red]**Первая строка\nВторая строка**[/red]\nТретья строка',lines=text.split('\n'),modified='2026-10-27';
const files=['Example','Other','Third'].flatMap(title=>[{name:title+' -.wav',size:wav.length,modified},{name:title+'.txt',size:99,modified}]);
const timing={version:1,track:'Example -.wav',trackSize:wav.length,trackModified:modified,lyrics:'Example.txt',lyricsModified:modified,lines:[{line:0,text:lines[0],seconds:1},{line:1,text:lines[1],seconds:5}]};
const browser=await chromium.launch({channel:'msedge',headless:true});const errors=[],report=[];
try{
 for(const role of ['teacher','student']){
  const context=await browser.newContext({viewport:{width:1440,height:1000}});let order=['third','example','other'];
  await context.route('**/auth/session',r=>r.fulfill({contentType:'application/json',body:'{"authenticated":false}'}));
  await context.route('**/api',async r=>{const body=JSON.parse(r.request().postData());let data={ok:true};if(body.action==='library')data={role,ownId:'test',preferences:{readingFont:'modern'},students:[{id:'test',name:'Учебный ансамбль',key:'fake-key123',kind:'individual',songOrder:order,files,meta:{example:{author:'Учебный автор',translation:'Перевод первой\nПеревод второй\nПеревод третьей',timings:timing}}}]};if(body.action==='url')data={href:'https://135.106.183.211/media?fixture='+encodeURIComponent(body.name)};if(body.action==='waveform')data={peaks:Array.from({length:80},(_,i)=>(i%8+1)/10),duration:16,tonality:{tonic:0,mode:'major'},tempo:null};if(body.action==='setSongOrder'){order=body.order;data={order};}await r.fulfill({contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify(data)});});
  await context.route('**/media?*',r=>r.fulfill({contentType:new URL(r.request().url()).searchParams.get('fixture')?.endsWith('.txt')?'text/plain; charset=utf-8':'audio/wav',headers:{'Access-Control-Allow-Origin':'*'},body:new URL(r.request().url()).searchParams.get('fixture')?.endsWith('.txt')?text:wav}));
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  const base=`http://127.0.0.1:${server.address().port}/?api=cloud#/${role==='teacher'?'t':'s'}/fake-key123${role==='teacher'?'/s/test':''}`;
  await page.goto(base+'/song/example');await page.locator('.song-edit-button').waitFor();
  assert.equal(await page.locator('.standalone-widget').isVisible(),true);assert.equal(await page.locator('.standalone-pattern').evaluate(el=>!(el.closest('.garden-select')||el).hidden),role==='teacher');
  assert.equal(await page.locator('.p-metro-btn').count(),0);assert.equal(await page.locator('.song .waveform-canvas').count(),0);
  assert.equal(await page.locator('.lyrics-font').first().locator('option').count(),8);
  await page.locator('.chip').first().click();await page.waitForFunction(()=>document.querySelector('#song-audio').duration===16);
  await page.locator('.p-waveform').press('Home');await page.locator('.p-waveform').press('ArrowRight');await page.waitForFunction(()=>document.querySelector('#song-audio').currentTime>=5);
  await page.locator('.p-play').click();assert(await page.locator('#song-audio').evaluate(a=>a.paused));
  assert(!await page.locator('#player .p-seek').isVisible());
  await page.locator('.p-more').click();assert(await page.getByRole('button',{name:'Высота',exact:true}).isVisible());assert(!await page.locator('.player-track-tools').innerText().then(t=>/BPM|Метроном/.test(t)));await page.getByRole('button',{name:'Закрыть настройки',exact:true}).click();
  for(const theme of ['light','dark'])for(const [width,height]of [[320,844],[390,844],[844,390],[1440,1000]])for(const scale of [85,100,125,150]){
   await page.setViewportSize({width,height});await page.evaluate(({theme,scale})=>{const t=document.querySelector('.theme-choice');t.value=theme;t.dispatchEvent(new Event('change',{bubbles:true}));const s=document.querySelector('.interface-scale');s.value=String(scale);s.dispatchEvent(new Event('change',{bubbles:true}));},{theme,scale});await page.waitForTimeout(60);
   assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),`${role} ${theme} ${width} ${scale}: overflow`);
   const centers=await page.evaluate(()=>{const r=document.querySelector('#player').getBoundingClientRect();return {axis:r.x+r.width/2,c:[...document.querySelectorAll('#player .p-controls>.p-btn')].map(e=>{const x=e.getBoundingClientRect();return x.x+x.width/2;})};});assert.equal(centers.c.length,5);assert(Math.abs(centers.c[2]-centers.axis)<2,`center ${width}/${scale}`);
   if(scale===100&&[390,1440].includes(width))await page.screenshot({path:path.join(out,`${published?'published':'local'}-${role}-${theme}-${width}.png`)});report.push({role,theme,width,height,scale});
  }
  await page.setViewportSize({width:390,height:844});await page.evaluate(()=>{const s=document.querySelector('.interface-scale');s.value='100';s.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.getByRole('button',{name:'Таймкоды',exact:true}).click();await page.locator('.timing-input').first().fill('0:02:75');await page.getByRole('button',{name:'Свернуть таймкоды, сохранив черновик'}).click();await page.locator('.timing-resume').click();assert.equal(await page.locator('.timing-input').first().inputValue(),'0:02:75');await page.screenshot({path:path.join(out,`timing-${role}.png`)});await page.getByRole('button',{name:'Свернуть таймкоды, сохранив черновик'}).click();
  await page.goto(base);await page.locator('.sort').waitFor({state:'attached'});await page.locator('.sort').selectOption('manual',{force:true});await page.locator('.song-order-grip').first().waitFor();assert.equal(await page.locator('[data-song-key]').first().getAttribute('data-song-key'),'third');await page.locator('.song-order-grip').first().press('ArrowDown');await page.waitForTimeout(500);assert.deepEqual(order,['example','third','other']);assert(!await page.locator('main').innerText().then(t=>/(^|\n)false($|\n)/.test(t)));
  const grips=page.locator('.song-order-grip');await grips.last().evaluate(el=>el.scrollIntoView({block:'center'}));const from=await grips.last().boundingBox(),to=await grips.first().boundingBox();await page.mouse.move(from.x+from.width/2,from.y+from.height/2);await page.mouse.down();await page.mouse.move(to.x+to.width/2,to.y+5,{steps:15});await page.mouse.up();await page.waitForTimeout(300);assert.deepEqual(order,['other','example','third'],'pointer drag must save the new order');
  await page.screenshot({path:path.join(out,`library-${role}.png`)});await context.close();
 }
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(out,`${published?'published':'local'}-checks.json`),JSON.stringify({states:report.length,errors,personalOrder:true,timingDraft:true,synthetic:true},null,2));console.log(JSON.stringify({published,states:report.length,errors,personalOrder:true,timingDraft:true}));
}finally{await browser.close();server.close();}

