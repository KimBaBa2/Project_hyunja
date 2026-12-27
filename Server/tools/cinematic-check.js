// Exercise the presentation with normal snapshots and controlled tick sequences.
// Nothing is sent back to the match. The browser paths use the same server as the demo.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {Match, nearby, RULES} from '../src/match.js';
import {privateState} from '../src/effects.js';
import {serve} from '../src/server.js';

const match=new Match({random:()=>.5});
const hero=Object.assign(match.join({nickname:'검객'}),{x:500,y:450,augment:'hwasan',cards:'H02 H04 H07 H11 H15 HU1'.split(' ')});
const monk=Object.assign(match.join({nickname:'권사'}),{x:590,y:450,augment:'shaolin',cards:'S02 S06 S07 S11 S13 SU1'.split(' ')});
const game=await serve({port:0,screenPort:0});
const dir='../Logs/cinematic/';
let browser;
try {
  await mkdir(dir,{recursive:true});
  browser=await chromium.launch({channel:process.env.BROWSER||'chrome'});
  const phone=await browser.newPage({viewport:{width:390,height:844},isMobile:true});
  const wall=await browser.newPage({viewport:{width:1366,height:768}});
  const errors=[];
  for(const page of [phone,wall]){
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(page===wall ? game.screen.replace('ws:','http:').replace('/screen','/') : game.url);
    await page.waitForFunction(()=>frame && background.naturalWidth && characters.naturalWidth);
    await page.evaluate(()=>{ws.onmessage=null;stopped=true;});
  }
  const initial=match.snapshot();
  const {encodeFrame,decodeFrame}=globalThis.battleFrame;
  function personal(tick,hp,kills=0,feedback=[]){
    hero.hp=hp;
    hero.kills=kills;
    match.tick=tick;
    const s=nearby({...match.snapshot(),feedback},hero);
    return decodeFrame(encodeFrame(s,hero,RULES),RULES,
      {...s,...privateState(hero),cards:hero.cards,selfId:hero.id},{1:hero.nickname,2:monk.nickname});
  }
  const event=(kind,value)=>({tick:7,owner:1,target:kind==='kill'?2:1,x:500,y:450,kind,value});
  const show=async (page,state)=>page.evaluate(s=>update(s),state);
  const label=async()=>phone.evaluate(()=>{
    const seen=[], original=ctx.fillText;
    ctx.fillText=function(s,...a){seen.push(s);original.call(this,s,...a);};
    try {draw();} finally {ctx.fillText=original;}
    return seen.join('|');
  });
  for(const [tick,hp,level] of [[1,91,null],[2,90,'low'],[3,45,'critical'],[4,15,'last'],[5,8,'last']]){
    await show(phone,personal(tick,hp));
    assert.equal(await phone.locator('.arena').getAttribute('data-peril'),level);
  }
  await phone.screenshot({path:dir+'peril.png'});
  assert.deepEqual(await phone.evaluate(()=>{
    const strong={first:2,start:0,own:true,tier:damageTier(30)};
    const light={...strong,tier:damageTier(15)};
    const compression=(hit,ms)=>impactPose(hit,ms).sx;
    return [compression(strong,0)===compression(strong,50),
      compression(light,0)>compression(light,50),compression(strong,120)<1,
      compression(strong,220)===1];
  }),[true,true,true,true]);
  await show(phone,personal(6,8));
  const saved=personal(7,158,1,[event('kill',12),event('heal',150)]);
  await show(phone,saved);
  assert.match(await label(),/기사회생\s+8 → 158/);
  assert.equal(await phone.locator('.arena').getAttribute('data-peril'),null);
  await phone.screenshot({path:dir+'rescue.png'});
  await phone.evaluate(()=>{frame=null;});
  await show(phone,saved);
  assert.doesNotMatch(await label(),/기사회생/);
  await show(phone,personal(8,8,1));
  await show(phone,personal(9,12,1,[{...event('heal',4),tick:9}]));
  assert.doesNotMatch(await label(),/기사회생/);
  const opponent={kind:'HU1',owner:2,start:10,x:monk.x,y:monk.y,angle:180};
  await show(phone,{...personal(10,8,1),cues:[opponent]});
  assert.equal(await phone.evaluate(()=>spotlight),null);
  await show(phone,{...personal(11,8,1),skillCasts:[3]});
  assert.equal(await phone.evaluate(()=>spotlight?.kind),'HU1');
  await show(phone,{...personal(12,8),watching:2,targets:[2],selfId:0});
  assert.equal(await phone.evaluate(()=>spotlight),null);
  assert.equal(await phone.locator('.arena').getAttribute('data-peril'),null);
  console.log('PASS heavy pose hold, phone peril thresholds, confirmed reward, reload, regular heal, own cast and spectator cut');

  const live=tick=>({...initial,tick,broadcast:{kills:[1,0]}});
  const ending={...live(30),phase:'finished',alive:1,players:[initial.players[0],{...initial.players[1],hp:0}],
    result:{winner:1,reason:'survivor',nickname:'검객',finalists:[],victoryLine:'여기까지다.'}};
  const duel=async()=>{
    for(let tick=12;tick<30;tick+=2)await show(wall,live(tick));
    assert.ok(await wall.locator('#duel').isVisible());
    assert.ok(await wall.locator('#desk').isHidden());
    await show(wall,ending);
  };
  const reset=()=>wall.evaluate(()=>{studio.reset();frame=null;});
  await show(wall,live(1));
  await show(wall,{...live(2),cues:[{kind:'HU1',owner:1,start:2,angle:0,x:500,y:450}]});
  assert.match(await wall.locator('#castName').textContent(),/검객.*일섬/);
  await wall.waitForTimeout(180);
  await wall.screenshot({path:dir+'cast.png'});
  await reset();
  await show(wall,live(4));
  const before=await wall.evaluate(()=>studio.lastLens.x);
  const story={...live(6),broadcast:{focus:{seq:2,id:1,tick:6,title:'기사회생',detail:'HP 8 → 158'}}};
  await show(wall,story);
  await wall.waitForTimeout(420);
  assert.ok(await wall.evaluate(()=>studio.lastLens.x)<before);
  await wall.screenshot({path:dir+'feature.png'});
  await duel();
  assert.ok(await wall.locator('#review').isVisible());
  assert.ok(await wall.evaluate(()=>$('outcome').inert && frame.tick===30 && studio.finaleDelay>1));
  await wall.click('#stopReplay');
  await show(wall,ending);
  assert.ok(await wall.locator('#review').isHidden());
  assert.ok(await wall.evaluate(()=>!$('outcome').inert && frame.result.winner===1 && !studio.finaleDelay));
  await reset();
  await show(wall,ending);
  assert.ok(await wall.locator('#review').isHidden());
  await reset();
  await duel();
  await wall.waitForSelector('#review',{state:'hidden',timeout:3500});
  assert.ok(await wall.locator('.ending').count());
  await reset();
  await wall.emulateMedia({reducedMotion:'reduce'});
  await duel();
  assert.ok(await wall.locator('#review').isHidden());
  await wall.click('#recapPlay');
  assert.ok(await wall.locator('#review').isVisible());
  await reset();
  assert.ok(await wall.locator('#review').isHidden());
  assert.deepEqual(errors,[]);
  console.log('PASS duel framing, cast and highlight tracking, skip, deduplication, automatic and reduced-motion replay');
} finally {
  await browser?.close();
  game.close();
}
