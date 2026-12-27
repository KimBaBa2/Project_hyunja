// Deterministic local display check. Unlike arena150-check, this places three
// participants and submits two simultaneous decisions between server ticks.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {serve} from '../src/server.js';
import {Match,RULES} from '../src/match.js';
import {peer,ticket} from './peer.js';

const dir='../Logs/hazards/';
await mkdir(dir,{recursive:true});
const match=new Match({random:()=>0.4}); // two vertical swords on separate paths
const game=await serve({match,port:0,screenPort:Number(process.env.CHECK_SCREEN_PORT || 0)});
let browser;
try {
  browser=await chromium.launch({channel:process.env.BROWSER || 'chrome'});
  const errors=[];
  async function open(mobile) {
    const p=await browser.newPage({viewport:mobile ? {width:390,height:844} : {width:1440,height:900},
      isMobile:mobile,hasTouch:mobile});
    p.setDefaultTimeout(8000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(mobile ? game.url : game.screen.replace('ws:', 'http:').replace('/screen','/'));
    return p;
  }
  const wall=await open(false), left=await open(true), right=await open(true);
  const views=[wall,left,right];
  const capture=(page,name)=>page.screenshot({path:dir+name+'.png'});
  const see=(fn,options)=>Promise.all(views.map(p=>p.waitForFunction(fn,undefined,options)));
  const same=async fn=>{
    const rows=await Promise.all(views.map(p=>p.evaluate(fn)));
    for (const row of rows) assert.deepEqual(row,rows[0]);
    return rows[0];
  };
  await left.fill('#nickname','구름');
  await left.waitForFunction(()=>document.querySelector('#saveStatus').textContent.includes('참가 확정'));
  await right.fill('#nickname','소나무');
  await right.waitForFunction(()=>document.querySelector('#saveStatus').textContent.includes('참가 확정'));
  const third=peer(game.url,await ticket(game.url));
  await third.ready;
  await third.profile('달빛');
  for (const page of [left,right]) await page.click('[data-choice=tang]');
  const ack=third.until(m=>m.type==='augmentAck');
  third.ws.send(JSON.stringify({type:'augment',choice:'tang'}));
  assert.equal((await ack).status,'applied');
  await wall.click('#start');
  await see(()=>frame?.phase==='selection');
  const [a,b,c]=match.players;
  for (const [i,p] of match.players.entries()) {
    assert.equal(p.augment,'tang');
  }
  assert.equal(match.choose(c,{type:'choose',mode:'guard',seq:1}),'applied');
  const setup=RULES.selectionRounds*RULES.selectionSeconds+RULES.zoneSeconds;
  await wall.waitForFunction(()=>frame?.tick>0,undefined,{timeout:(setup+5)*1000});
  match.players.forEach((p,i)=>Object.assign(p,{x:[400,460,860][i],y:300}));
  assert.ok([a,b].every(p=>p.augment==='tang' && p.cards.length>0));
  for (const p of [a,b]) assert.equal(match.choose(p,{type:'choose',mode:'guard',seq:1}),'applied');
  await see(()=>frame.hazards.length===2);
  const pair=await same(()=>frame.hazards);
  assert.ok(pair.every(h=>h.kind==='sword' && h.due-h.start===20));
  assert.notEqual(pair[0].x,pair[1].x);
  await Promise.all([capture(left,'weapon-warning'),capture(wall,'two-weapons'),right.reload()]);
  await right.waitForFunction(()=>frame?.hazards?.length===2);
  assert.deepEqual(await right.evaluate(()=>frame.hazards),pair);
  await see(()=>frame.tick>=frame.hazards[0]?.due && frame.hazards.length===2);
  await capture(left,'in-flight');
  await see(()=>frame.hits.filter(h=>h.kind==='sword').length===2);
  const strikes=await same(()=>frame.hits.filter(h=>h.kind==='sword'));
  // Equipped Tang guards reduce the first 15-point hit by 15%, carrying fractions.
  const guardedSword=Math.floor(15*.85);
  assert.deepEqual(strikes.map(h=>h.damage),[guardedSword,guardedSword]);
  assert.deepEqual(strikes.map(h=>h.to),[a.id,b.id]);
  console.log('Two guards, two simultaneous swords, reload and first impacts',strikes.map(h=>h.tick));

  c.x=430; // enter both spray areas, without changing server clocks or counters
  await see(()=>frame.hazards.some(h=>h.kind==='rock' && frame.tick<h.due),{timeout:15000});
  const rocks=await same(()=>frame.hazards.filter(h=>h.kind==='rock'));
  assert.equal(rocks.length,3);
  assert.ok(rocks.every(h=>h.due-h.start===30));
  await Promise.all([capture(left,'rock-warning'),capture(wall,'three-rocks')]);
  await left.evaluate(()=>ws.close());
  await left.waitForFunction(()=>frame?.hazards?.some(h=>h.kind==='rock') && ws.readyState===1);
  assert.deepEqual(await left.evaluate(()=>frame.hazards.filter(h=>h.kind==='rock')),rocks);
  await see(()=>frame.hits.some(h=>h.kind==='rock'));
  const hits=await same(()=>frame.hits.filter(h=>h.kind==='rock'));
  assert.equal(hits.length,3);
  assert.equal(new Set(hits.map(h=>h.to)).size,3);
  assert.ok(hits.every(h=>h.tick===rocks[0].due && h.damage===20));
  await see(()=>frame.players.some(p=>p.stunUntil>frame.tick));
  const outlines=await wall.evaluate(()=>{
    const colors=[];
    // Compact tags use fillText on a dark plate, regular ones also strokeText.
    const original=ctx.fillText;
    ctx.fillText=function(...args){
      colors.push(this.strokeStyle);
      original.apply(this,args);
    };
    try { draw(); } finally { delete ctx.fillText; }
    return colors;
  });
  assert.ok(outlines.length>0 && !outlines.includes('#ffda60'),'stun ring color leaked into the tags');
  await Promise.all([capture(left,'stun'),capture(wall,'impact')]);
  assert.equal(await left.locator('[data-mode=evade]').isDisabled(),true);
  await see(()=>frame.players.every(p=>!p.stunUntil));
  assert.equal(await left.locator('[data-mode=evade]').isEnabled(),true);
  assert.equal(match.players.reduce((sum,p)=>sum+p.environment,0),2*guardedSword+3*20);
  assert.deepEqual(errors,[]);
  console.log('Three overlapping zones, reconnect, single hits and stun recovery',hits.map(h=>h.tick));
} finally {
  await browser?.close();
  game.close();
}
