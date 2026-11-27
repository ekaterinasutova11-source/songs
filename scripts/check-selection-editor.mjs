// Real browser check of the production editor factory; no API or user data.
// Set NODE_PATH to a local Playwright installation before running this script.
import fs from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');
const published = process.argv.includes('--published');
const publicFiles = new Map();
if (published) {
  for (const name of ['app.js','style.css','garden.css','selection-menu.js','lyrics.js','appearance.js']) {
    const response = await fetch('https://135.106.183.211/' + name, {cache:'no-store'});
    assert.equal(response.status,200); publicFiles.set(name,await response.text());
  }
}
const source = published ? publicFiles.get('app.js') : fs.readFileSync('app.js', 'utf8');
const factory = source.slice(source.indexOf('function lyricsEditorBox('), source.indexOf('// Редактор песни.'));
const helper = source.slice(source.indexOf('function h('), source.indexOf('const plural'));
const harness = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/garden.css">
<style>body{padding:90px 14px 80px} .test-metro{position:fixed;top:0;left:0;right:0;height:75px;background:var(--surface);z-index:9999} .test-save{position:fixed;bottom:0;background:var(--surface);height:56px;left:0;right:0;z-index:9999}</style>
<div class="test-metro">Метроном</div><main></main><div class="test-save">Сохранить всё</div>
<script type="module">
import {attachSelectionMenu} from '/selection-menu.js';
import {initAppearance,textPalette,markerPalette} from '/appearance.js';
initAppearance();
import {renderLyrics,editorToMarkup,COLORS,normalizeColor} from '/lyrics.js';
const toast=message=>{throw Error(message)};
${helper}\n${factory}
window.editors = [lyricsEditorBox(), lyricsEditorBox('Перевод')];
for(const editor of window.editors){editor.setValue('Первое слово\\nВторая строка');document.querySelector('main').append(editor.el)}
</script>`;
const allowed = new Map(['style.css','garden.css','selection-menu.js','lyrics.js','appearance.js'].map(n=>['/'+n,n]));
const server = http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(harness)}
  const file=allowed.get(req.url);
  if(!file){res.statusCode=404;return res.end()}
  res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript; charset=utf-8':'text/css');res.end(published ? publicFiles.get(file) : fs.readFileSync(file));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({channel:'msedge',headless:true});
const errors=[];
try {
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(()=>window.editors?.length===2);
  const select=async(index=0)=>{
    await page.evaluate(index=>{
      const area=window.editors[index].el.querySelector('.lyrics-edit');area.scrollIntoView({block:'center'});area.focus();
      const node=[...area.childNodes].find(n=>n.nodeType===3);
      const range=document.createRange();range.setStart(node,0);range.setEnd(node,6);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    },index);
    await page.waitForTimeout(200);
  };
  await select();
  const editor=page.locator('.lyrics-editor').first();
  const toolbar=editor.getByRole('toolbar');
  assert(await toolbar.isVisible());
  const box=await toolbar.boundingBox();assert(box.x>=0 && box.x+box.width<=390);
  await toolbar.getByRole('button',{name:'Жирный (Ctrl+B)',exact:true}).click();
  await toolbar.getByRole('button',{name:'Цвет букв',exact:true}).click();
  let dialog=page.getByRole('dialog',{name:'Цвет букв',exact:true});
  let bounds=await dialog.boundingBox();assert(Math.abs(bounds.y+bounds.height-836)<3);
  await dialog.getByRole('button',{name:'Цвет букв: Синий',exact:true}).click();
  await page.waitForTimeout(180);
  await toolbar.getByRole('button',{name:'Цвет маркера',exact:true}).click();
  dialog=page.getByRole('dialog',{name:'Цвет маркера',exact:true});
  await dialog.getByRole('button',{name:'Цвет маркера: Зелёный',exact:true}).click();
  await page.waitForTimeout(180);
  const markup=await page.evaluate(()=>window.editors[0].getValue());
  assert(markup.includes('**'));assert(markup.includes('[blue]'));assert(markup.includes('#a5d6a7'));
  await toolbar.getByRole('button',{name:'Цвет букв',exact:true}).click();
  await page.keyboard.press('Escape');await page.waitForTimeout(180);
  assert.equal(await page.evaluate(()=>window.editors[0].getValue()),markup);
  assert.equal(await page.evaluate(()=>getSelection().toString()),'Первое');
  await select(1);
  assert(!await toolbar.isVisible());
  const second=page.locator('.lyrics-editor').nth(1);
  await second.getByRole('button',{name:'Цвет маркера',exact:true}).click();
  await page.getByRole('dialog',{name:'Цвет маркера',exact:true}).getByRole('button',{name:'Цвет маркера: Голубой',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.editors[0].getValue()),markup);
  // Keyboard-sized visible area, narrow screen and desktop anchoring.
  for(const width of [320,1100]){
    await page.setViewportSize({width,height:440});await select(1);
    await second.getByRole('button',{name:'Цвет букв',exact:true}).click();
    const d=page.getByRole('dialog',{name:'Цвет букв',exact:true});
    const r=await d.boundingBox();assert(r.x>=0 && r.y>=0 && r.x+r.width<=width && r.y+r.height<=440);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>document.documentElement.style.zoom='1.5');
  await select(0);
  const zoomed=await toolbar.boundingBox();assert(zoomed.x>=0 && zoomed.x+zoomed.width<=390);
  await toolbar.getByRole('button',{name:'Цвет букв',exact:true}).click();
  const zoomedPalette=await page.getByRole('dialog',{name:'Цвет букв',exact:true}).boundingBox();
  assert(zoomedPalette.x>=0 && zoomedPalette.x+zoomedPalette.width<=390 && zoomedPalette.y+zoomedPalette.height<=844);
  await page.keyboard.press('Escape');await page.evaluate(()=>document.documentElement.style.zoom='1');
  await page.setViewportSize({width:390,height:844});await select(1);
  await second.getByRole('button',{name:'Цвет букв',exact:true}).click();
  fs.mkdirSync('outputs',{recursive:true});await page.screenshot({path:'outputs/selection-editor-mobile.png'});
  await page.evaluate(()=>document.querySelector('main').replaceChildren());
  await page.waitForTimeout(180);
  assert.equal(await page.locator(':popover-open').count(),0);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({published,formattingPreserved:true,independentEditors:true,paletteAtBottom:true,narrowAndDesktopFit:true,scale150Fits:true,cleanup:true,errors}));
} finally {await browser.close();server.close()}
