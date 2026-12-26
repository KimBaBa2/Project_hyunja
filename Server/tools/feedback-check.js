import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { Match, nearby, RULES } from '../src/match.js';
import { privateState, ultimate } from '../src/effects.js';
import { serve } from '../src/server.js';

function replay(loadout,ticks,mode='attack'){
  const m=new Match({random:()=>.5});
  const p=Object.assign(m.join({nickname:'현자'}),{x:500,y:450,mode,cards:loadout.split(' '),
    augment:{H:'hwasan',S:'shaolin',T:'tang'}[loadout[0]]});
  const q=Object.assign(m.join({nickname:'상대'}),{x:536,y:450,ready:999,
    cards:'S02 S06 S07 S11 S13 SU1'.split(' '),augment:'shaolin'});
  const {encodeFrame,decodeFrame}=globalThis.battleFrame;
  return ticks.map(t=>{
    while(m.tick<t){
      if(m.tick===6&&p.augment==='hwasan'){
        p.stored=3;
        m.choose(p,{type:'choose',seq:1,mode:'attack'});
      }
      if(m.tick===1&&mode==='guard'&&p.augment==='shaolin')ultimate(p,m.tick,[p,q]);
      m.step();
    }
    const s=nearby(m.snapshot(),p);
    return decodeFrame(encodeFrame(s,p,RULES),RULES,
      {...s,...privateState(p),cards:p.cards,selfId:p.id},{1:p.nickname,2:q.nickname});
  });
}

const game=await serve({port:0,screenPort:0});
let browser;
try{
  await mkdir('../Logs/feedback',{recursive:true});
  browser=await chromium.launch({channel:process.env.BROWSER||'chrome'});
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(game.url);
  await page.waitForFunction(()=>frame&&rules&&background.naturalWidth&&characters.naturalWidth&&attack.naturalHeight&&thrust.naturalHeight);
  await page.evaluate(()=>{ws.onmessage=null;});

  async function sample(name,states,expected,absent){
    const result=await page.evaluate(([before,after])=>{
      let now=0;
      performance.now=()=>now;
      frame=null;
      update(before);
      now=100;
      update(after);
      const original=ctx.fillText;
      let labels=[];
      ctx.fillText=function(s,...args){labels.push(s);return original.call(this,s,...args);};
      const capture=ms=>{labels=[];now=ms;draw();return labels;};
      const initial=capture(170).slice();
      now=200;
      update(after);
      const repeated=capture(570);
      ctx.fillText=original;
      // Paint the same immutable frame pair again for the screenshot.
      now=0;frame=null;update(before);now=100;update(after);now=170;draw();
      return {initial,repeated};
    },states);
    await page.screenshot({path:'../Logs/feedback/'+name+'.png'});
    for(const re of expected)assert.match(result.initial.join('|'),re,name+' '+JSON.stringify(result));
    if(absent)assert.doesNotMatch(result.initial.join('|'),absent,name);
    assert.doesNotMatch(result.repeated.join('|'),/−[0-9]|폭발 임박|차력·잔향|추가타|오독 폭발/);
    console.log(name,result.initial.join(' '));
  }

  await sample('charge',replay('H02 H04 H09 H10 H15 HU2',[6,7],'guard'),[/차력·잔향  21/,/−21/]);
  await sample('follow',replay('S02 S05 S07 S11 S13 SU1',[7,8]),[/추가타  12/,/−12/]);
  await sample('stack',replay('T02 T04 T07 T12 T13 TU1',[36,37]),[/독 4\/5/,/폭발 임박/],/−[0-9]/);
  await sample('poison',replay('T02 T04 T07 T12 T13 TU1',[48,49]),[/오독 폭발  72/,/−72/],/독 4\/5/);
  await sample('wait',replay('S02 S05 S07 S11 S13 SU1',[1,2],'guard'),[/연권 · 공격 대기/],/명중|−[0-9]/);
  await sample('finish',replay('S02 S05 S07 S11 S13 SU1',[61,62],'guard'),[],/연권|명중|−[0-9]/);
  assert.deepEqual(errors,[]);
} finally {
  await browser?.close();
  game.close();
}
