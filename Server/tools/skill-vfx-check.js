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
// Capture a real HU3 cast, including the first snapshot after landing.
const blinkMatch=new Match();
const blade=blinkMatch.join(),enemy=blinkMatch.join();
Object.assign(blade,{x:600,y:400,augment:'hwasan',cards:['H01','H02','H03','H04','H14','HU3']});
Object.assign(enemy,{x:690,y:400,augment:'shaolin'});
blinkMatch.tick=300;
assert.equal(ultimate(blade,blinkMatch.tick,blinkMatch.players),'applied');
for(let age=0;age<=12;age++){
  blinkMatch.tick++;
  blade.y=400+age*4;
  prepare(blinkMatch,blinkMatch.players,[]);
  samples.set(300+age,structuredClone({...blinkMatch.snapshot(),spectators:0}));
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
    for (const watching of [false,true]) {
      const blink=age=>show(300+age,1,watching);
      assert.deepEqual(await blink(0),{blink:0});
      assert.deepEqual(await blink(5),{blink:15});
      assert.deepEqual(await blink(5),{blink:15});
      if(!watching) await page.screenshot({path:dir+'/blink-'+screen+'.png'});
      assert.deepEqual(await blink(11),{blink:33});
      assert.deepEqual(await blink(12),{});
    }
    // Two overlapping casts use independent clocks and centers. One caster
    // is outside the nearby player list, so only its cue has coordinates.
    const casts=await page.evaluate(()=>{
      const draws=[],original=ctx.drawImage;
      ctx.save();
      ctx.resetTransform();
      ctx.drawImage=function(image,x,y,w,h,...rest){
        if(image===skills.blink.image){
          const {e,f}=ctx.getTransform();
          draws.push([y/h*skills.blink.columns+x/w,e,f]);
        }
        original.call(this,image,x,y,w,h,...rest);
      };
      try {
        frame.cues=[{kind:'HU3',owner:1,start:frame.tick-2,x:0,y:0},
                    {kind:'HU3',owner:3,start:frame.tick-6,x:90,y:80}];
        const positions=new Map([[1,{x:50,y:40}]]);
        drawSkills(positions,10,10,1,18,false,tickArrived);
        drawSkills(positions,10,10,1,18,false,tickArrived+600);
      } finally { ctx.drawImage=original; ctx.restore(); }
      return draws;
    });
    assert.deepEqual(casts,[[6,50,40],[18,100,90]]);
    await page.close();
  }
  for(const name of ['Fist','Gold','Mint','Fan','Rain','Wall','InkSlash','PlumSeal']){
    const file='Skill'+name+'.png';
    assert.deepEqual(await readFile('public/'+file),await readFile('../Assets/Resources/'+file+'.bytes'));
  }
  const png=await readFile('../Assets/Resources/SkillPlumBlink.png.bytes','base64');
  const compare=await browser.newPage();
  await compare.goto(game.url);
  const matches=await compare.evaluate(async png=>{
    const web=skills.blink.image,unity=new Image();
    unity.src='data:image/png;base64,'+png;
    await Promise.all([unity.decode(),web.decode()]);
    // Canvas 2D rounds premultiplied colors differently for PNG and WebP.
    // Read the straight RGBA bytes from textures instead.
    const gl=document.createElement('canvas').getContext('webgl');
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,gl.NONE);
    const pixels=image=>{
      const texture=gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,texture);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
      gl.bindFramebuffer(gl.FRAMEBUFFER,gl.createFramebuffer());
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
      const {naturalWidth:w,naturalHeight:h}=image;
      const data=new Uint8Array(w*h*4);
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,data);
      return data;
    };
    const a=pixels(unity),b=pixels(web);
    return [web,unity].every(i=>i.naturalWidth===6*176 && i.naturalHeight===6*176) &&
      a.some(v=>v) && a.every((v,i)=>v===b[i]);
  },png);
  assert.ok(matches,'Plum Blink WebP differs from Unity sheet');
  assert.deepEqual(errors,[]);
  console.log('Verified all nine sheets, burst/finisher frames, expiry, camera cut, repeated snapshot and Unity PNG parity');
}finally{
  await browser?.close();
  game.close();
}
