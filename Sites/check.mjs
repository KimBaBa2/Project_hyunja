import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';

import {portalUrl} from '../Server/src/portal.js';
import worker from '../Logs/sites/dist/server/index.js';

const require = createRequire(new URL('../Server/package.json',import.meta.url));
const {chromium} = require('playwright-core');
const {PNG} = require('pngjs');
const jsQR = require('jsqr');
let mode='offline';
const env = {BUCKET:{get:async()=>({json:async()=>({mode,expires:Date.now()+10000,url:mode==='offline'?null:'https://test.trycloudflare.com/join/'+'1'.repeat(24)})})}};
const server = createServer(async (req,res)=>{
  const resp = await worker.fetch(new Request('http://localhost'+req.url),env);
  if(resp.status === 302 && resp.headers.get('location') === 'https://test.trycloudflare.com/join/'+'1'.repeat(24)) {
    res.writeHead(302,{location:'/test-landing'});
    return res.end();
  }
  if(req.url === '/test-landing') return res.end('ok');
  res.writeHead(resp.status,Object.fromEntries(resp.headers));
  res.end(Buffer.from(await resp.arrayBuffer()));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch({channel:'chrome'});
  const live=process.argv.includes('--live');
  const url=live ? portalUrl : 'http://127.0.0.1:'+server.address().port;
  for (const [width,height] of [[390,844],[1440,900],[320,568],[768,1024]]) {
    const page=await browser.newPage({viewport:{width,height},isMobile:width<800,hasTouch:width<800});
    page.setDefaultTimeout(7000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const response=await page.goto(url);
    assert.ok(response.ok());
    await page.waitForSelector('#join:enabled');
    const text = await page.locator('#join').textContent();
    console.log(width,text,await page.evaluate(()=>[innerWidth,innerHeight,document.documentElement.scrollWidth,document.documentElement.scrollHeight]));
    await page.screenshot({path:'Logs/main'+width+'.png',fullPage:true});
    assert.ok(text==='경기 다시 확인' || (live && text==='내 방 입장하기'));
    assert.equal(await page.locator('h1').innerText(),'천하제일 현자대전');
    const sprites=await page.locator('.sects .sprite').evaluateAll(async items=>{
      const sheet=new Image();
      sheet.src='/characters.png?v=16';
      await sheet.decode();
      const lastRow=sheet.naturalHeight/34-1;
      return items.map(item=>{
        const css=getComputedStyle(item);
        return [item.parentElement.dataset.sect,css.width===css.height,css.backgroundSize,
          Math.round(parseFloat(css.backgroundPositionY)*lastRow/100)];
      });
    });
    assert.deepEqual(sprites,[['shaolin',true,'600% auto',2],['hwasan',true,'600% auto',6],['tang',true,'600% auto',9]]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    await page.click('button[data-dialog="guide"]');
    await page.click('#guide .secondary');
    await page.waitForSelector('details');
    for (const id of ['hwasan','shaolin','tang']) {
      await page.click('#filter [data-sect="'+id+'"]');
      assert.equal(await page.locator('details').count(),18);
      await page.locator('summary').first().click();
      assert.ok(await page.locator('details p').first().isVisible());
    }
    await page.screenshot({path:'Logs/book'+width+'.png'});
    await page.click('#book .close');
    await page.click('.share');
    const png=PNG.sync.read(await page.locator('#share img').screenshot());
    assert.equal(jsQR(new Uint8ClampedArray(png.data),png.width,png.height)?.data,portalUrl);
    await page.click('#share .close');
    if(!live) {
      mode='join';
      await page.click('#join');
      await page.waitForURL('**/test-landing');
      mode='offline';
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
} finally { await browser?.close(); server.close(); }
