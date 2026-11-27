// Full site UI on synthetic materials. No real student/key/media is used.
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)('playwright');
const published=process.argv.includes('--published');
const root=process.cwd();
const server=http.createServer(async(req,res)=>{
  try{
    const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname).slice(1)||'index.html';
    if(!/^[\w./-]+$/.test(name)||name.includes('..')||!(/^[\w-]+\.(js|css|html)$/.test(name)||name.startsWith('assets/'))){res.statusCode=404;return res.end()}
    const body=published?Buffer.from(await (await fetch('https://sadzvuka.ru/'+name)).arrayBuffer()):fs.readFileSync(path.join(root,name));
    res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css':name.endsWith('.html')?'text/html; charset=utf-8':'application/octet-stream');res.end(body);
  }catch{res.statusCode=404;res.end()}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const context=await browser.newContext({viewport:{width:1320,height:1000}});
  await context.route('https://135.106.183.211/api',async route=>{
    const action=JSON.parse(route.request().postData()).action;
    await route.fulfill({contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify(action==='library'?{
      role:'student',ownId:'test',students:[{id:'test',name:'Учебный пример',key:'fake-key123',kind:'individual',
        files:[{name:'Example -.mp3'},{name:'Example.txt'}],meta:{example:{translation:'Первая строка перевода.\nВторая строка перевода.'}}}],
    }:{href:'https://135.106.183.211/media?token=fake-ui-test'})});
  });
  await context.route('https://135.106.183.211/media?*',r=>r.fulfill({contentType:'text/plain',headers:{'Access-Control-Allow-Origin':'*'},body:'[color=#1565c0]Первая строка[/color]\n[mark=#ce93d8]Вторая строка[/mark]'}));
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?api=cloud#/s/fake-key123/song/example`);
  await page.getByRole('button',{name:'Рядом',exact:true}).click({timeout:8000}).catch(async error=>{console.log(JSON.stringify({errors,text:await page.locator('body').innerText()}));throw error});
  await page.waitForTimeout(250);
  assert(await page.getByText('Одно существительное или словосочетание — максимум два слова. С каким ощущением ты поёшь?',{exact:true}).isVisible());
  assert(await page.locator('.variant-slot .variant-download').count()===1);
  for(const theme of ['dark','light']){
    await page.getByLabel('Тема оформления',{exact:true}).selectOption(theme);await page.waitForTimeout(100);
    assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
    assert(await page.locator('.reading.two').isVisible());
    const readable=await page.evaluate(async()=>{
      const {contrast}=await import('/appearance.js');
      return [...document.querySelectorAll('.lyrics-text [data-readable]')].every(el=>{
        let bg=el;while(bg&&['rgba(0, 0, 0, 0)','transparent'].includes(getComputedStyle(bg).backgroundColor))bg=bg.parentElement;
        return contrast(getComputedStyle(el).color,getComputedStyle(bg).backgroundColor)>=4.5;
      });
    });assert(readable);
    await page.screenshot({path:`outputs/comfort-site-${theme}.png`,fullPage:true});
  }
  await page.getByRole('button',{name:'Изменить',exact:true}).click();
  await page.waitForSelector('.lyrics-edit:not(.loading)');
  const source=await page.locator('.lyrics-edit').first().innerHTML();
  const unchanged=await page.evaluate(async()=>{
    const {editorToMarkup}=await import('/lyrics.js');return editorToMarkup(document.querySelector('.lyrics-edit'));
  });
  await page.getByLabel('Тема оформления',{exact:true}).selectOption('dark');await page.waitForTimeout(100);
  assert.equal(await page.evaluate(async()=>{const{editorToMarkup}=await import('/lyrics.js');return editorToMarkup(document.querySelector('.lyrics-edit'))}),unchanged);
  for(const width of [320,390]){
    await page.setViewportSize({width,height:844});
    assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth));
  }
  assert(source.length>0);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({published,impulseReminder:true,themeSwitch:true,originalColorsPreserved:true,downloadInsideTrack:true,besideAvailable:true,narrowFits:true,errors}));
}finally{await browser.close();server.close()}
