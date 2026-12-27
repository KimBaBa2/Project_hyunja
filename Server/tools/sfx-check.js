// Local smoke check with real Web Audio decoding, one display and two mobile contexts.
// Browser playback calls and transfers are measurable here. Speaker quality needs a listening test.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { Match, nearby, RULES } from '../src/match.js';
import { serve } from '../src/server.js';

function measureAudio() {
  const decoded = new WeakSet();
  const active = new Set();
  const stats = window.audioStats = {decoded:0, music:[], loops:0, peak:0, active:0, starts:[], failures:0};
  const decode = AudioContext.prototype.decodeAudioData;
  AudioContext.prototype.decodeAudioData = function (...args) {
    const result = decode.apply(this,args);
    result.then(buffer => {
      decoded.add(buffer);
      if (buffer.duration>30) stats.music.push(buffer.duration);
      else stats.decoded++;
    }, () => stats.failures++);
    return result;
  };
  function finish(source) {
    active.delete(source);
    stats.active = active.size;
  }
  const {start, stop} = AudioBufferSourceNode.prototype;
  AudioBufferSourceNode.prototype.start = function (...args) {
    start.apply(this,args);
    // Ignore any silent startup buffer. Only count actual decoded audio.
    if (!decoded.has(this.buffer)) return;
    if (this.loop) {
      stats.loops++;
      this.addEventListener('ended',()=>stats.loops--,{once:true});
      return;
    }
    active.add(this);
    stats.active = active.size;
    stats.peak = Math.max(stats.peak, active.size);
    const slash = slashes.at(-1);
    stats.starts.push({phase:frame?.phase, tick:frame?.tick,
      strong:slash?.start === arrived ? !!slash.strong : null,
      offset:Math.round((args[1] || 0)*1000)});
    this.addEventListener('ended', () => finish(this), {once:true});
  };
  AudioBufferSourceNode.prototype.stop = function (...args) {
    stop.apply(this,args);
    // A voice can be reused immediately, before its asynchronous ended callback.
    if (!args[0] || args[0] <= this.context.currentTime) finish(this);
  };
}

const manifest = JSON.parse(await readFile(new URL('../public/sfx.json', import.meta.url),'utf8'));
const phoneFiles = [manifest.shared.file];
const wallFiles = [...phoneFiles,manifest.wall.file];
const browser = await chromium.launch({channel:process.env.BROWSER || 'chrome'});
let game;
const errors = [];
async function client(wall = false) {
  const page = await browser.newPage({viewport:wall ? {width:1440,height:900} : {width:390,height:844},
    isMobile:!wall,hasTouch:!wall});
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => {
    if (msg.type() === 'error' && msg.text().includes('/sfx')) errors.push(msg.text());
  });
  page.on('requestfailed', r => {
    if (new URL(r.url()).pathname.startsWith('/sfx')) errors.push(r.url());
  });
  await page.addInitScript(measureAudio);
  await page.goto(wall ? game.screen.replace('ws:', 'http:').replace('/screen','/') : game.url);
  await page.waitForSelector('#lobby');
  return page;
}
const pressed = p => p.getAttribute('#soundToggle','aria-pressed');
const report = p => p.evaluate(() => ({
  ...audioStats,
  files:performance.getEntriesByType('resource').filter(r => /\.(json|mp3)$/.test(r.name))
    .map(r => ({file:new URL(r.name).pathname,bytes:r.transferSize,body:r.encodedBodySize}))
}));
async function waitForAudio(page, count) {
  await page.waitForFunction(n => audioStats.decoded === n || audioStats.failures ||
    document.querySelector('#soundToggle').getAttribute('aria-pressed') === 'false', count);
  const result = await report(page);
  assert.equal(result.decoded,count,'Audio unavailable: ' + JSON.stringify({errors,result}));
}
async function check(page, label, banks, limit) {
  const {files, failures, decoded, peak, starts} = await report(page);
  const expected = banks.length;
  assert.equal(failures,0,label);
  assert.equal(decoded,expected,label);
  const paths = expected ? ['/sfx.json', ...banks] : [];
  if (banks.includes(manifest.wall.file)) paths.push('/lotus-pond.mp3','/epic-boss-battle.mp3');
  assert.deepEqual(files.map(f => f.file).sort(),paths.sort(),label);
  assert.ok(peak <= limit && (expected ? starts.length > 0 : !starts.length),label);
  console.log(label, {files, decoded, starts:starts.length, peak});
  return files;
}
// Compare decoded sword starts with the actual slash registered by updateEffects.
async function checkPlum(wall, phone) {
  const match = new Match({random:()=>.5});
  Object.assign(match.join({nickname:'매화'}),{x:440,y:350,augment:'hwasan',count:3,cards:['H02','H04']});
  Object.assign(match.join({nickname:'소림'}),{x:490,y:350,augment:'shaolin',ready:100});
  const states = [match.snapshot()];
  for (let i=1;i<=5;i++) {
    match.step();
    if (i%2) states.push(match.snapshot());
  }
  const {encodeFrame,decodeFrame} = globalThis.battleFrame;
  const mobile = states.map(state => {
    const self = state.players[0];
    const view = {...nearby(state,self),selfId:self.id};
    return decodeFrame(encodeFrame(view,self,RULES),RULES,view,{1:'매화',2:'소림'});
  });
  for (const [page,views] of [[wall,states],[phone,mobile]]) {
    const sounds = await page.evaluate(async views=>{
      ws.onmessage = null;
      sound.reset();
      frame = null;
      const first = audioStats.starts.length;
      update(views[0]);
      for (const state of views.slice(1)) {
        await new Promise(resolve=>setTimeout(resolve,100));
        update(state);
        update(state); // duplicate delivery must be silent
      }
      return audioStats.starts.slice(first);
    },views);
    const {sword,hit,heavy} = manifest.shared.clips;
    const cuts = sounds.filter(s=>s.offset===sword[0]).map(s=>[s.tick,s.strong]);
    if (page === phone) {
      const contacts = sounds.filter(s=>s.offset===hit[0] || s.offset===heavy[0]);
      assert.deepEqual(contacts.map(s=>[s.tick,s.offset===heavy[0]]),[[1,false],[3,true],[5,false]]);
    }
    console.log(page===wall?'Display cuts':'Phone cuts',cuts);
    assert.deepEqual(cuts,[[1,false],[3,true],[5,false]]);
  }
}

async function profile(page, value) {
  await page.fill('#nickname',value);
  await page.waitForFunction(expected => frame?.registered === expected,Boolean(value));
}

try {
  game = await serve({port:0,screenPort:0,fullRoster:true});
  const [wall,a,b] = await Promise.all([client(true),client(),client()]);
  console.log(process.env.BROWSER || 'chrome',browser.version(),'loopback, 1 display and 2 mobile contexts');
  assert.equal(await pressed(wall),'true');
  assert.equal(await pressed(a),'false');
  assert.equal(await pressed(b),'false');
  await profile(a,'소리 확인');
  await profile(b,'무음 확인');
  await check(a,'Phone before opt-in',[],0);
  await check(wall,'Display before first interaction',[],0);
  await wall.click('#openCredits');
  await waitForAudio(wall,2);
  await wall.click('#credits button');
  await wall.waitForFunction(()=>audioStats.loops===1 && audioStats.music.length===1);
  await wall.click('#mixOpen');
  await wall.locator('#musicLevel').press('Home');
  await wall.waitForFunction(()=>audioStats.loops===0);
  await wall.locator('#musicLevel').press('End');
  await wall.waitForFunction(()=>audioStats.loops===1);
  await wall.locator('#mixPanel form button').click();
  await wall.waitForFunction(() => audioStats.starts.length > 0);
  await a.tap('#soundToggle');
  await waitForAudio(a,1);
  await a.tap('[data-choice=shaolin]');
  await a.waitForFunction(() => frame.loadout?.augment === 'shaolin' && audioStats.starts.length > 0);
  await check(a,'Phone enabled',phoneFiles,5);
  await a.tap('#soundToggle');
  assert.equal(await pressed(a),'false');
  assert.equal((await report(a)).active,0);
  const mutedAt = (await report(a)).starts.length;
  await a.tap('[data-choice=hwasan]');
  await a.waitForFunction(() => frame.loadout?.augment === 'hwasan');
  assert.equal((await report(a)).starts.length,mutedAt);
  assert.equal(await pressed(wall),'true');
  assert.equal(await pressed(b),'false');

  await a.reload();
  await a.waitForSelector('#appearance');
  assert.equal(await pressed(a),'false');
  await check(a,'Phone after reload',[],0);
  await a.tap('#soundToggle');
  await waitForAudio(a,1);
  await a.tap('#openCredits');
  await a.tap('#credits button');
  await a.waitForFunction(() => audioStats.starts.length > 0);
  const reloaded = await check(a,'Phone after re-enabling',phoneFiles,5);
  assert.equal(reloaded.find(f => f.file === manifest.shared.file).bytes,0,'MP3 should be cached');

  // Leave both phones in spectator mode so all 150 slots can be filled by bots.
  await Promise.all([profile(a,''),profile(b,'')]);
  await wall.waitForFunction(() => frame.count === 0);
  await wall.click('#fill');
  await wall.waitForFunction(() => frame.count === 150 && frame.bots === 150);
  await wall.click('#start');
  await a.waitForFunction(() => frame.phase === 'battle' && frame.targets.length > 0);
  // Phone effects do not imply consent to start the spectator music.
  assert.equal(await a.getAttribute('#soundToggle','aria-pressed'),'false');
  await a.tap('#soundToggle');
  await a.waitForFunction(()=>audioStats.loops===1);
  const beforeWatch = (await report(a)).starts.length;
  await a.selectOption('#target',{index:1});
  await a.waitForFunction(() => frame.watching && frame.selfId === 0);
  await wall.waitForFunction(() => frame.phase === 'battle' && frame.tick >= 120, null, {timeout:25000});
  const spectator = (await report(a)).starts.slice(beforeWatch);
  assert.ok(spectator.some(s=>s.offset===manifest.shared.clips.watch[0]));
  assert.ok(spectator.length>1,'Expected spectator mix');
  await a.tap('#soundToggle');
  const {starts,peak} = await report(wall);
  const countdown = starts.filter(s => s.phase === 'countdown' && s.offset === manifest.wall.clips.count[0]).length;
  const battle = starts.filter(s => s.phase === 'battle').length;
  console.log('150 bots', {countdown,battle});
  assert.ok(countdown >= 2 && battle > 5 && peak > 1, 'Expected countdown and overlapping battle sounds');
  await check(wall,'Display in battle',wallFiles,8);
  const {loops,music} = await report(wall);
  assert.equal(loops,1);
  assert.equal(music.length,2);
  // 32 bars of 4/4 at 144 BPM. Allow less than one extra MP3 frame at the seam.
  assert.ok(Math.abs(music[1] - 32*4*60/144) < .024);
  assert.equal(await wall.textContent('#nowPlaying'),'Epic Boss Battle');
  await check(b,'Phone never enabled',[],0);
  await checkPlum(wall,a);
  // Reuse the bundled waiting track as a user-selected final. No file upload.
  await wall.click('#mixOpen');
  await wall.setInputFiles('#finalTrack',fileURLToPath(new URL('../public/lotus-pond.mp3',import.meta.url)));
  await wall.waitForFunction(()=>document.getElementById('nowPlaying').textContent==='선택한 결승곡');
  await wall.click('#mixPanel summary');
  await wall.click('#defaultTrack');
  await wall.waitForFunction(()=>document.getElementById('nowPlaying').textContent==='Epic Boss Battle' && audioStats.loops===1);
  await wall.click('#mixPanel form button');
  await wall.evaluate(()=>sound.update({...frame,phase:'finished',tick:frame.tick+2,result:{winner:1}}));
  await wall.waitForFunction(()=>audioStats.loops===0);
  assert.equal(await wall.textContent('#nowPlaying'),'경기 종료');
  await wall.click('#soundToggle');
  await wall.waitForFunction(()=>audioStats.loops===0);
  assert.equal((await report(wall)).active,0);
  assert.equal(await pressed(a),'true');
  assert.deepEqual(errors,[]);
} finally {
  game?.close();
  await browser.close();
}
