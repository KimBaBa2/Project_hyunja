// Replay real casts on a fixed clock in the public canvas, a phone and a spectator view.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { Match, nearby, RULES } from '../src/match.js';
import { ultimate, prepare, punch } from '../src/effects.js';
import { serve } from '../src/server.js';

const dir = '../Logs/skills';
await mkdir(dir,{recursive:true});
const m = new Match();
const positions = [[342,412],[684,225],[984,370],[428,618],[765,693],[1072,570],[1082,348]];
const ids = ['SU1','SU2','SU3','TU1','TU2','TU3',null];
for (const [i,[x,y]] of positions.entries()) {
  const p=m.join();
  const cards = ids[i]?.startsWith('T') ? 'T01 T06 T07 T12 T14' : 'S01 S06 S08 S11 S15';
  Object.assign(p,{x,y,augment:cards[0]==='S'?'shaolin':'tang',cards:cards.split(' ').concat(ids[i]),ready:999});
}
m.tick=20;
const [caster]=m.players;
for (const p of m.players.slice(0,-1)) assert.equal(ultimate(p,m.tick,m.players),'applied');
const samples = new Map();
for(let age=0;age<=120;age++){
  m.tick++;
  prepare(m,m.players,[]);
  if(age===7 || age===59){
    caster.punch={x:1,y:0};
    punch(caster,m.players,[]);
  }
  if([8,12,16,54,60,63,74,120].includes(age))samples.set(age,structuredClone({...m.snapshot(),spectators:0}));
}
for(const [age,s] of samples) await writeFile(dir+'/'+age+'.json',JSON.stringify(s));
await writeFile(dir+'/rules.json',JSON.stringify({rules:RULES,url:'local'}));
const game=await serve({port:0,screenPort:0});
let browser;
try{
  browser=await chromium.launch({channel:process.env.BROWSER || 'chrome'});
  const errors=[];
  for(const mobile of [false,true]){
    const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1440,height:900},isMobile:mobile,hasTouch:mobile});
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(mobile?game.url:game.screen.replace('ws:','http:').replace('/screen','/'));
    await page.waitForFunction(()=>frame && rules && background.naturalWidth &&
      Object.values(skills).every(s=>s.image.naturalWidth));
    await page.evaluate(()=>{ws.onmessage=null;frame=null;});
    const show=async (age,focus=1,watching=false)=>{
      const state=samples.get(age);
      const view=mobile?{...nearby(state,watching?{watching:focus}:state.players[focus-1]),
        selfId:watching?0:focus,ultimate:watching?undefined:focus===1?'백팔나한권':'만천화우',used:!watching}:state;
      return page.evaluate(state=>{
        performance.now=()=>state.tick*rules.tickMs;
        update(state);
        const draws=[];
        const original=ctx.drawImage;
        ctx.drawImage=function(image,x,y,w,h,...rest){
          const skill=Object.entries(skills).find(([,s])=>s.image===image);
          if(image===thrust)throw new Error("Overlapping base thrust during flurry");
          if(skill && draws.some(([name])=>name===skill[0]))throw new Error("Duplicate "+skill[0]);
          if(skill)draws.push([skill[0],y/h*skill[1].columns+x/w]);
          original.call(this,image,x,y,w,h,...rest);
        };
        try{draw()}finally{ctx.drawImage=original}
        return Object.fromEntries(draws);
      },view);
    };
    const screen = mobile?'phone':'wall';
    const first=await show(8);
    assert.equal(first.fist,12);
    if(!mobile){
      assert.deepEqual(first,{wall:8,fist:12,gold:6,fan:9,mint:6,rain:10});
      await page.screenshot({path:dir+'/active.png'});
    }
    assert.equal((await show(12,6)).rain,15);
    assert.equal((await show(16,6)).rain,19);
    await page.screenshot({path:dir+'/burst-'+screen+'.png'});
    assert.equal((await show(54)).fist,81);
    const finish=await show(60);
    assert.equal(finish.fist,90);
    assert.ok(!('wall' in finish || 'mint' in finish));
    await page.screenshot({path:dir+'/finish-'+screen+'.png'});
    assert.equal((await show(63,1,true)).fist,94);
    assert.equal((await show(63,1,true)).fist,94);
    assert.ok(!('fist' in await show(74)));
    assert.deepEqual(await show(120),{});
    // Replay the warning disappearing without sending a second cue.
    const base = samples.get(120);
    for (const age of [4,7,8,16,24,72,73]) {
      const tick = base.tick+1+age;
      const origin = {x:caster.x,y:caster.y,angle:0,start:tick-age};
      const cues = [];
      if (age<8) cues.push({...origin,owner:1,target:0,kind:'HU1',until:origin.start+8});
      if (age<24) cues.push({...origin,owner:2,target:1,kind:'HU2',until:origin.start+24});
      samples.set(200+age,{...base,phase:'battle',tick,cues});
    }
    for (const watching of [false,true]) {
      const replay = age => show(200+age,1,watching);
      assert.deepEqual(await replay(4),{ink:4,plum:6});
      assert.equal((await replay(7)).ink,7);
      assert.deepEqual(await replay(8),{ink:8,plum:12});
      assert.equal((await replay(8)).ink,8);
      assert.deepEqual(await replay(16),{ink:16,plum:24});
      if (!watching) await page.screenshot({path:dir+'/hua-'+screen+'.png'});
      assert.deepEqual(await replay(24),{ink:24});
      assert.deepEqual(await replay(72),{ink:72});
      assert.deepEqual(await replay(73),{});
    }
    await page.close();
  }
  for(const name of ['Fist','Gold','Mint','Fan','Rain','Wall','InkSlash','PlumSeal']){
    const file='Skill'+name+'.png';
    assert.deepEqual(await readFile('public/'+file),await readFile('../Assets/Resources/'+file+'.bytes'));
  }
  assert.deepEqual(errors,[]);
  console.log('Verified all eight sheets, burst/finisher frames, expiry, camera cut, repeated snapshot and Unity PNG parity');
}finally{
  await browser?.close();
  game.close();
}
