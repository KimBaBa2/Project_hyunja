import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {hostGrant} from '../Server/src/portal.js';
import {serve} from '../Server/src/server.js';
import {Match} from '../Server/src/match.js';
import {verifier,operators} from '../Server/src/operators.js';
const testPassword=randomBytes(24).toString('hex');
import worker from '../Logs/sites/dist/server/index.js';

const {chromium} = createRequire(new URL('../Server/package.json',import.meta.url))('playwright-core');

async function exercise(browser,site,game,match,setRole) {
  const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.stack));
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
  const login = async password=>{
    await page.fill('#password',password);
    await page.click('#unlock');
    assert.equal(await page.inputValue('#password'),'');
  };
  await login('wrong-test-value');
  await see('message','비밀번호를 확인해 주세요');
  assert.ok(await page.isHidden('#panel'));
  await login(testPassword);
  await see('phase','개설 대기');
  assert.ok(await page.isVisible('#lock'));
  await page.reload();
  await page.waitForSelector('#password:visible');
  assert.ok(await page.isHidden('#panel'));
  setRole('visitor');
  await page.reload();
  await see('message','권한이 없는');
  assert.ok(await page.isHidden('#signin'));
  await login(testPassword);
  await see('phase','개설 대기');
  await page.click('#lock');
  await page.waitForSelector('#password:visible');
  setRole('owner');
  await page.reload();
  await see('phase','개설 대기');
  assert.ok(await page.isVisible('#logout'));
  console.log('anonymous login, wrong password, other account, logout, reload, owner OK');
  setRole(null);
  await page.reload();
  await page.waitForSelector('#password:visible');
  await login(testPassword);
  await see('phase','개설 대기');
  assert.ok(await page.isHidden('#logout'));
  assert.equal(await page.inputValue('#required'),'150');
  await page.click('[data-n="2"]');
  await snap('standby');
  await page.click('#command');
  await page.waitForSelector('dialog',{state:'hidden'});
  await see('phase','참가 접수 중');
  assert.ok(await page.isDisabled('#command'));
  console.log('opening OK');
  const code = await page.textContent('#entryCode');
  assert.match(code,/^\d{6}$/);
  const wall = await browser.newPage({viewport:{width:1366,height:768}});
  wall.on('pageerror',err=>errors.push(err.stack));
  await wall.goto(game.screen.replace('ws:','http:').replace('/screen','/'));
  await wall.waitForSelector('#roomCode:visible');
  assert.equal(await wall.textContent('#roomCode'),code);
  await wall.screenshot({path:'Logs/host-wall.png'});
  const phones=[];
  for (const n of [1,2,3]) {
    const phone=await browser.newPage({viewport:{width:360,height:760},isMobile:true,hasTouch:true});
    phone.on('pageerror',err=>errors.push(err.stack));
    phones.push(phone);
    await phone.goto(game.url);
    await phone.waitForSelector('#entryCode:visible');
    assert.equal(await phone.locator('#nickname').count(),0);
    if (n===1) {
      await phone.screenshot({path:'Logs/host-phone.png'});
      await phone.fill('#entryCode',code==='000000'?'111111':'000000');
      await phone.click('#enter');
      await phone.waitForFunction(()=>document.getElementById('entryStatus').textContent.includes('일치'));
    }
    await phone.fill('#entryCode',code);
    await phone.click('#enter');
    await phone.waitForSelector('#nickname:visible');
    await phone.fill('#nickname','참가점검'+n);
    await phone.waitForFunction(()=>document.getElementById('saveStatus').textContent.includes('저장 완료'));
  }
  await see('roster','참가점검3');
  await page.click('#roster button[data-kick="3"]');
  await page.click('#cancel');
  await page.click('#roster button[data-kick="3"]');
  await page.click('#confirm');
  await phones[2].waitForSelector('#exitReason:visible');
  await phones[2].reload();
  await phones[2].waitForSelector('body[data-blocked]');
  assert.ok(await phones[2].isHidden('#enter'));
  await phones[0].reload();
  await phones[0].waitForFunction(()=>document.getElementById('nickname')?.value==='참가점검1');
  await see('roster','참가점검2');
  await see('count','2');
  await see('seats','사용 중 2 / 150석');
  await see('seats','복귀 예약 0석');
  console.log('wall, gate, kick and reconnect OK');
  await snap('waiting');
  assert.equal(await page.locator('#roster li').count(),2);
  await confirm();
  await see('phase','시작 준비');
  console.log('roster, threshold and start OK');
  await see('phase','무공 선택');
  match.result={winner:0,reason:'draw',finalists:[]};
  await see('phase','경기 종료');
  assert.ok(await page.isHidden('#access'));
  await wall.waitForSelector('#roomCodePanel',{state:'hidden'});
  await page.fill('#required','5');
  const first = game.url;
  await confirm();
  await see('phase','참가 접수 중');
  await see('number','5');
  assert.notEqual(game.url,first);
  assert.notEqual(await page.textContent('#entryCode'),code);
  await phones[0].waitForSelector('#entryCode:visible');
  await phones[0].fill('#entryCode',code);
  await phones[0].click('#enter');
  await phones[0].waitForFunction(()=>document.getElementById('entryStatus').textContent.includes('일치'));
  console.log('round change and old code expiry OK');
  await page.click('#endRoom');
  await page.click('#cancel');
  assert.equal(await page.textContent('#phase'),'참가 접수 중');
  await page.click('#endRoom');
  await page.click('#confirm');
  await see('phase','개설 대기');
  assert.equal(await page.getAttribute('#logout','href'),'/signout-with-chatgpt?return_to=%2Fadmin');
  await page.click('#lock');
  await page.waitForSelector('#password:visible');
  assert.ok(await page.isHidden('#panel'));
  assert.deepEqual(errors,[]);
  console.log('room closed and session expiry OK');
}

async function local() {
  const adminCode=randomBytes(32).toString('hex');
  const match = new Match({fullRoster:true});
  const game=await serve({port:0,screenPort:0,standby:true,adminCode,match,operators:operators(await verifier(testPassword))});
  let role;
  const env = {ARENA_OWNER_EMAIL:'owner@example.test',BUCKET:{get:async()=>({json:async()=>({url:'https://admin.trycloudflare.com/join/'+'0'.repeat(24),start:10,expires:Date.now()+30000,mode:'standby',grant:hostGrant(adminCode)})})}};
  const realFetch=globalThis.fetch;
  globalThis.fetch=(url,opts)=>realFetch(url.replace('https://admin.trycloudflare.com/',game.local+'/'),opts);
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
