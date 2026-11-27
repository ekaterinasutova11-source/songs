// Public synthetic routes only: no pupil keys, materials or mutations.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');
const target = 'https://sadzvuka.ru';
const query = '?from=www-check&value=a%2Bb%20c';
const fragment = '#/s/synthetic-access-key/space/primer-a1/song/primer';
const report = {checkedAt:new Date().toISOString(), redirects:[], browserRoutes:[]};
for (const scheme of ['http', 'https']) {
  for (const path of ['/', '/index.html', '/downloads/sad-zvuka-0.5.1-test.apk']) {
    const response = await fetch(`${scheme}://www.sadzvuka.ru${path}${query}`, {method:'HEAD', redirect:'manual', signal:AbortSignal.timeout(15000)});
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), target + path + query);
    report.redirects.push({scheme, path, status:response.status, preservesQuery:true});
  }
}
const post = await fetch('https://www.sadzvuka.ru/api', {method:'POST', body:'{}', redirect:'manual', signal:AbortSignal.timeout(15000)});
assert.equal(post.status, 308);
assert.equal(post.headers.get('location'), target + '/api');
report.methodPreservingRedirect = true;
const browser = await chromium.launch({channel:'msedge', headless:true});
try {
  const page = await browser.newPage({viewport:{width:1100,height:760}});
  for (const origin of ['http://www.sadzvuka.ru', 'https://www.sadzvuka.ru', 'https://135.106.183.211']) {
    await page.goto(origin + '/' + query + fragment, {waitUntil:'domcontentloaded'});
    await page.waitForURL(url => url.origin === target);
    const arrived = new URL(page.url());
    assert.equal(arrived.hash, fragment);
    assert.equal(arrived.search, query);
    report.browserRoutes.push({sourceOrigin:origin, destinationOrigin:arrived.origin, preservedSpaceAndSong:true, preservedFragment:true});
  }
  const response = await page.goto('https://www.sadzvuka.ru/', {waitUntil:'networkidle'});
  assert.equal(response.status(), 200);
  assert(await page.getByRole('link', {name:'Сад звука — на главную'}).isVisible());
  await page.screenshot({path:'outputs/www-domain-browser.png'});
  report.homepageReady = true;
} finally { await browser.close(); }
fs.writeFileSync('outputs/www-domain-verification.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
