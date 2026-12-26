import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {serve} from '../Server/src/server.js';
import {Match} from '../Server/src/match.js';
import {peer,ticket} from '../Server/tools/peer.js';
import worker from '../Logs/sites/dist/server/index.js';

const {chromium} = createRequire(new URL('../Server/package.json',import.meta.url))('playwright-core');

export async function exercise(browser,site,game,adminCode,match,live=false) {
  const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const snap = name=>page.screenshot({path:'Logs/host-'+name+'.png',fullPage:true});
  const see = (id,text) => page.waitForFunction(([id,text])=>document.getElementById(id).textContent.includes(text),[id,text]);
  const confirm = async () => {
    await page.click('#command');
    await page.click('#confirm');
    await page.waitForSelector('dialog',{state:'hidden'});
  };
  await page.goto(site);
  await page.click('.manage');
  await page.waitForSelector('#login:visible');
  await snap('login');
  await page.fill('#code','00000-00000-00000-00000');
  await page.click('#login button');
  await see('message','코드를 확인');
  await page.fill('#code',adminCode.match(/.{5}/g).join('-'));
  await page.click('#login button');
  await see('phase','개설 대기');
  console.log('login and incorrect code handling OK');
  await page.reload();
  await see('phase','개설 대기');
  assert.equal(await page.inputValue('#required'),'150');
  await page.click('[data-n="2"]');
  await snap('standby');
  await page.click('#command');
  await page.click('#cancel');
  assert.equal(await page.textContent('#phase'),'개설 대기');
  await confirm();
  await see('phase','참가 접수 중');
  assert.ok(await page.isDisabled('#command'));
  console.log('opening OK');
  const users = [];
  for(const n of [1,2]) {
    if(live) {
      const phone = await browser.newPage({viewport:{width:360,height:740},isMobile:true,hasTouch:true});
      phone.setDefaultTimeout(30000);
      await phone.goto(site);
      await phone.getByText('경기 참가하기',{exact:true}).click();
      await phone.waitForURL(game.url);
      await phone.fill('#nickname','참가점검'+n);
      await phone.waitForFunction(()=>document.getElementById('saveStatus').textContent.includes('저장 완료'));
      users.push(phone);
    } else {
      const p=peer(game.url,await ticket(game.url));
      await p.ready;
      await p.profile('참가점검'+n);
      users.push(p);
    }
  }
  await see('roster','참가점검2');
  await snap('waiting');
  assert.equal(await page.locator('#roster li').count(),2);
  await confirm();
  await see('phase','시작 준비');
  console.log('roster, threshold and start OK');
  await see('phase','무공 선택');
  match.result={winner:0};
  await see('phase','경기 종료');
  await page.fill('#required','5');
  const first = game.url;
  await confirm();
  await see('phase','참가 접수 중');
  await see('number','5');
  assert.notEqual(game.url,first);
  console.log('round change OK');
  if(live) {
    for(let n=0;n<15;n++){
      const r = await fetch(site+'/join',{redirect:'manual'});
      if(r.headers.get('location')===game.url) break;
      await sleep(1000);
    }
    assert.equal((await fetch(site+'/join',{redirect:'manual'})).headers.get('location'),game.url);
  }
  await page.click('#logout');
  await page.waitForSelector('#login:visible');
  await page.reload();
  await page.waitForSelector('#login:visible');
  assert.deepEqual(errors,[]);
  console.log('logout and reload OK');
}

async function local() {
  const adminCode=randomBytes(10).toString('hex');
  const match = new Match({fullRoster:true});
  const game=await serve({port:0,screenPort:0,standby:true,adminCode,match});
  const env = {BUCKET:{get:async()=>({json:async()=>({url:'https://admin.trycloudflare.com/join/'+'0'.repeat(24),start:10,expires:Date.now()+30000,mode:'standby',admin:true})})}};
  const realFetch=globalThis.fetch;
  globalThis.fetch=(url,opts)=>realFetch(url==='https://admin.trycloudflare.com/host'?game.local+'/host':url,opts);
  const server=createServer(async(req,res)=>{
    const body=[];
    for await (const chunk of req) body.push(chunk);
    const request = new Request('http://'+req.headers.host+req.url,{method:req.method,headers:req.headers,body:body.length?Buffer.concat(body):undefined});
    const response=await worker.fetch(request,env);
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  try {
    browser = await chromium.launch({channel:'chrome'});
    await exercise(browser,'http://127.0.0.1:'+server.address().port,game,adminCode,match);
  } finally {
    await browser?.close();
    server.close();
    await game.close();
    globalThis.fetch=realFetch;
  }
}
if (process.argv[1]?.endsWith('admin-check.mjs')) await local();
