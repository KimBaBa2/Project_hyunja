import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {hostGrant} from '../Server/src/portal.js';
import {serve} from '../Server/src/server.js';
import {Match} from '../Server/src/match.js';
import {peer,ticket} from '../Server/tools/peer.js';
import worker from '../Logs/sites/dist/server/index.js';

const {chromium} = createRequire(new URL('../Server/package.json',import.meta.url))('playwright-core');

async function exercise(browser,site,game,match,setRole) {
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
  assert.equal(await page.getAttribute('#signin','href'),'/signin-with-chatgpt?return_to=%2Fadmin');
  setRole('visitor');
  await page.reload();
  await see('message','권한이 없는');
  assert.ok(await page.isHidden('#signin'));
  setRole('owner');
  await page.reload();
  await see('phase','개설 대기');
  console.log('anonymous, non-owner and signed-in owner OK');
  await page.reload();
  await see('phase','개설 대기');
  assert.equal(await page.inputValue('#required'),'150');
  await page.click('[data-n="2"]');
  await snap('standby');
  await page.click('#command');
  await page.waitForSelector('dialog',{state:'hidden'});
  await see('phase','참가 접수 중');
  assert.ok(await page.isDisabled('#command'));
  console.log('opening OK');
  const users = [];
  for(const n of [1,2]) {
    const p=peer(game.url,await ticket(game.url));
    await p.ready;
    await p.profile('참가점검'+n);
    users.push(p);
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
  await page.click('#endRoom');
  await page.click('#cancel');
  assert.equal(await page.textContent('#phase'),'참가 접수 중');
  await page.click('#endRoom');
  await page.click('#confirm');
  await see('phase','개설 대기');
  assert.equal(await page.getAttribute('#logout','href'),'/signout-with-chatgpt?return_to=%2Fadmin');
  setRole(null);
  await page.reload();
  await page.waitForSelector('#login:visible');
  assert.deepEqual(errors,[]);
  console.log('room closed and session expiry OK');
}

async function local() {
  const adminCode=randomBytes(32).toString('hex');
  const match = new Match({fullRoster:true});
  const game=await serve({port:0,screenPort:0,standby:true,adminCode,match});
  let role;
  const env = {ARENA_OWNER_EMAIL:'owner@example.test',BUCKET:{get:async()=>({json:async()=>({url:'https://admin.trycloudflare.com/join/'+'0'.repeat(24),start:10,expires:Date.now()+30000,mode:'standby',grant:hostGrant(adminCode)})})}};
  const realFetch=globalThis.fetch;
  globalThis.fetch=(url,opts)=>realFetch(url==='https://admin.trycloudflare.com/host'?game.local+'/host':url,opts);
  const server=createServer(async(req,res)=>{
    const body=[];
    for await (const chunk of req) body.push(chunk);
    if (role) {
      req.headers['oai-authenticated-user-id'] = role;
      req.headers['oai-authenticated-user-email'] = role+'@example.test';
    }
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
    await exercise(browser,'http://127.0.0.1:'+server.address().port,game,match,value=>{role=value;});
  } finally {
    await browser?.close();
    server.close();
    await game.close();
    globalThis.fetch=realFetch;
  }
}
if (process.argv[1]?.endsWith('admin-check.mjs')) await local();
