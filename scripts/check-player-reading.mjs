// Real browser interaction with synthetic audio/text; no private access or writes.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');
const published = process.argv.includes('--published');
const text = '[red]**Первая строка\nВторая строка**[/red]\nТретья строка';
const raw = text.split('\n');
const wav = Buffer.alloc(44 + 16000 * 8 * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
const files = [{name:'Example -.wav', size:wav.length, modified:'2026-10-23'}, {name:'Example.txt', modified:'2026-10-23'}];
const timing = {version:1, track:files[0].name, trackSize:wav.length, trackModified:'2026-10-23', lyrics:'Example.txt', lyricsModified:'2026-10-23', lines:[{line:0, text:raw[0], seconds:1.25}, {line:1, text:raw[1], seconds:5.5}]};
let activeTiming = timing;
const server = http.createServer(async(req, res) => {
  try {
    const name = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
    if (!/^[\w./-]+$/.test(name) || name.includes('..')) throw Error();
    const bytes = published ? Buffer.from(await (await fetch('https://sadzvuka.ru/' + name)).arrayBuffer()) : fs.readFileSync(path.join(process.cwd(), name));
    res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.html') ? 'text/html' : 'application/octet-stream');
    res.end(bytes);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({channel:'msedge', headless:true});
try {
  const context = await browser.newContext({viewport:{width:390, height:844}});
  const errors = [];
  await context.route('https://135.106.183.211/api', async route => {
    const body = JSON.parse(route.request().postData());
    if (body.action === 'saveTimings') activeTiming = body.timings;
    const result = body.action === 'library' ? {role:'student', ownId:'test', students:[{id:'test', name:'Учебный пример', files, meta:{example:{timings:activeTiming, translation:'Перевод первой\nПеревод второй'}}}]} : body.action === 'url' ? {href:'https://135.106.183.211/media?fixture=' + (body.name.endsWith('.txt') ? 'text' : 'audio')} : {peaks:[.1,.4,.7,.2], duration:8};
    await route.fulfill({contentType:'application/json', headers:{'Access-Control-Allow-Origin':'*'}, body:JSON.stringify(result)});
  });
  await context.route('https://135.106.183.211/media?*', route => route.fulfill({contentType:route.request().url().endsWith('text') ? 'text/plain; charset=utf-8' : 'audio/wav', headers:{'Access-Control-Allow-Origin':'*'}, body:route.request().url().endsWith('text') ? text : wav}));
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?api=cloud#/s/fake-key123/song/example`);
  await page.locator('.chip').first().click();
  await page.locator('.p-text').click();
  await page.locator('#player-reading .lyric-timed').first().waitFor();
  assert.equal(await page.locator('#player-reading .lyric-timed').count(), 2);
  await page.locator('#player-reading').getByRole('button', {name:'Оригинал', exact:true}).click();
  assert(await page.locator('#player-reading .lyric-timed').first().isVisible());
  assert.equal(await page.locator('#player-reading .lyric-timed').nth(1).getAttribute('data-time'), '0:05:50');
  assert.equal(await page.locator('#player-reading .lyric-timed').nth(1).locator('b').innerText(), 'Вторая строка');
  assert(!await page.locator('#player-reading').innerText().then(t => t.includes('[/red]')));
  await page.locator('#player-reading .lyric-timed').nth(1).click();
  await page.waitForFunction(() => document.querySelector('#song-audio').currentTime >= 5.5);
  await page.locator('#player-reading').getByRole('button', {name:'Рядом', exact:true}).click();
  assert(await page.locator('#player-reading .reading.two').isVisible());
  for (const width of [320,390,1280]) {
    await page.setViewportSize({width, height:900});
    assert(!await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), `overflow at ${width}`);
    assert(await page.locator('.p-play').isVisible());
    assert(await page.locator('.p-seek').isVisible());
    assert(await page.locator('.p-title').evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), `title covered at ${width}`);
    const alignment = await page.evaluate(() => {
      const bar = document.querySelector('#player').getBoundingClientRect();
      const centers = [...document.querySelectorAll('.p-controls > .p-btn')].map(el => {const r = el.getBoundingClientRect(); return r.x + r.width / 2;});
      return {axis:bar.x + bar.width / 2, centers};
    });
    assert.equal(alignment.centers.length, 5);
    assert(Math.abs(alignment.centers[2] - alignment.axis) < 1, `play center at ${width}`);
    assert(Math.abs(alignment.centers[0] + alignment.centers[4] - alignment.axis * 2) < 1, `outer symmetry at ${width}`);
    assert(Math.abs(alignment.centers[1] + alignment.centers[3] - alignment.axis * 2) < 1, `seek symmetry at ${width}`);
    await page.screenshot({path:`outputs/player-reading-${width}.png`});
  }
  await page.getByRole('button', {name:'Свернуть текст в плеере', exact:true}).click();
  assert.equal(await page.locator('.p-text').getAttribute('aria-expanded'), 'false');
  await page.locator('.p-text').click();
  assert(await page.locator('#player-reading').isVisible());
  await page.getByRole('button', {name:'Таймкоды', exact:true}).click();
  await page.locator('.timing-input').first().fill('0:02:75');
  await page.locator('.timing-dialog').getByRole('button', {name:'Сохранить', exact:true}).click();
  await page.waitForFunction(() => document.querySelector('#player-reading .lyric-timed')?.dataset.time === '0:02:75');
  await page.locator('.p-close').click();
  assert.equal(await page.locator('#player-reading').innerText(), '');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({published, textAndTimings:true, styledLines:true, seek:true, translationBeside:true, responsive:true, errors}));
} finally { await browser.close(); server.close(); }
