import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {serve} from '../src/server.js';
import {cards} from '../src/cards.js';
import '../public/sfx.js';

const path = file => new URL('../' + file,import.meta.url);
const read = file => readFileSync(path(file));
const banks = JSON.parse(read('public/sfx.json'));

test('CC0 mix inventory covers every card, WAV master and shipping clip', () => {
  const inventory = read('audio/목록.md').toString();
  const rows = inventory.split('\n').filter(row => /^\| [HST](?:U[123]|\d\d) \|/.test(row));
  assert.deepEqual(rows.map(row => row.split('|').slice(1,3).map(s=>s.trim())),
    cards.map(c => [c.id,c.name]));
  const keys = [];
  for (const {file,clips} of Object.values(banks)) {
    const hash = createHash('sha256').update(read('public'+file)).digest('hex').slice(0,12);
    assert.equal(file, '/sfx-'+hash+'.mp3');
    let end = 0;
    for (const [key, [start, duration, priority]] of Object.entries(clips)) {
      keys.push(key);
      assert.ok(start>end && duration>0 && priority>=1 && priority<=5,key);
      end = start+duration;
      assert.ok(inventory.includes('`'+key+'`'),key);
      const wav = read('audio/wav/'+key+'.wav');
      assert.equal(wav.toString('ascii',0,4),'RIFF');
      assert.equal(wav.readUInt32LE(24),44100);
      assert.equal(wav.readUInt16LE(22),1);
      assert.ok(Math.abs(wav.readUInt32LE(40) / 88.2 - duration)<.02,key);
    }
  }
  assert.deepEqual(readdirSync(path('audio/wav')).sort(),keys.map(k=>k+'.wav').sort());
  assert.deepEqual(readdirSync(path('public')).filter(k=>k.endsWith('.mp3')).sort(),
    ['lotus-pond.mp3','epic-boss-battle.mp3',...Object.values(banks).map(b=>b.file.slice(1))].sort());
  const layers = read('audio/layers.txt').toString().split(/\r?\n/).filter(x=>x && !x.startsWith('#'));
  assert.deepEqual(layers.map(x=>x.split(' ')[0]).sort(), keys.sort());
});

test('serve only the web mixes, cache by content and revalidate the cue index', async t => {
  const game = await serve({port:0,screenPort:0});
  t.after(game.close);
  for (const base of [game.url,game.screen.replace('ws:', 'http:').replace('/screen','/')]) {
    const request = route => fetch(new URL(route,base));
    const page = await fetch(base);
    assert.match(page.headers.get('content-security-policy'),/connect-src 'self' ws:\/\//);
    const html = await page.text();
    assert.equal(html.includes('/victory-voice.js'),base !== game.url);
    assert.equal(html.includes('/music.js'),base !== game.url);
    if (base !== game.url) for (const route of ['/lotus-pond.mp3','/epic-boss-battle.mp3']) {
      const response = await request(route);
      assert.equal(response.headers.get('content-type'),'audio/mpeg');
      assert.equal(response.headers.get('cache-control'),'no-cache');
      assert.deepEqual(Buffer.from(await response.arrayBuffer()),read('public'+route));
    }
    const index = await request('/sfx.json');
    assert.equal(index.headers.get('cache-control'),'no-cache');
    assert.deepEqual(await index.json(),banks);
    for (const {file} of Object.values(banks)) {
      const response = await request(file);
      assert.equal(response.headers.get('content-type'),'audio/mpeg');
      assert.match(response.headers.get('cache-control'),/immutable/);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()),read('public'+file));
    }
    for (const file of ['/audio/wav/tap.wav','/source/rpg-foley.zip','/sfx-unknown.mp3'])
      assert.equal((await request(file)).status,404);
  }
});

test('mute during decode discards old playback, high priority wins and a failed load can retry', async t => {
  const started = new Set(), urls = [];
  let time = 0, fail = true;
  t.mock.method(globalThis,'fetch',async url=>{
    urls.push(url);
    if (fail) return {ok:false};
    return {ok:true,json:async()=>banks,arrayBuffer:async()=>new ArrayBuffer(1)};
  });
  class Context {
    get currentTime() { return time; }
    resume() { this.state = 'running'; }
    createDynamicsCompressor() { return {threshold:{},knee:{},ratio:{},attack:{},release:{},connect(){}}; }
    createGain() { return {gain:{setValueAtTime(){},linearRampToValueAtTime(){}},connect(){},disconnect(){}}; }
    async decodeAudioData() { return {}; }
    createBufferSource() {
      return {
        playbackRate:{}, connect(target) { this.output = target; return target; }, disconnect(){},
        start(when, offset) { this.when=when; this.offset=offset; started.add(this); },
        stop() { started.delete(this); this.onended(); }
      };
    }
  }
  const original = globalThis.AudioContext;
  globalThis.AudioContext = Context;
  t.after(()=>{ if (original) globalThis.AudioContext=original; else delete globalThis.AudioContext; });
  const audio = globalThis.createSfx({wall:false});
  audio.play('hit');
  assert.deepEqual(urls,[]);
  assert.equal(await audio.enable(),false);
  fail = false;
  const loading = audio.enable();
  audio.mute();
  assert.equal(await loading,false);
  audio.play('tap');
  assert.equal(started.size,0);
  assert.equal(await audio.enable(),true);
  assert.deepEqual(urls,['/sfx.json','/sfx.json',banks.shared.file]);
  for (const k of ['step','hit','sword','card','dodge','hit','battle']) audio.play(k);
  assert.equal(started.size,5);
  const foot = started.values().next().value;
  audio.play('HU1');
  assert.equal(started.size,5);
  assert.equal(started.has(foot),false);
  assert.ok([...started].some(s=>s.offset===banks.shared.clips.HU1[0]/1000));
  audio.reset();
  assert.equal(started.size,0);
  // Separate confirmed blades may arrive slightly under 100 ms apart.
  for (const key of ['sword','land']) {
    audio.play(key);
    time += .093;
    audio.play(key);
    assert.equal(started.size,2);
    audio.reset();
  }
  // A prior impact and footstep may still be active during a triple cut.
  for (const key of ['land','sword','landHeavy','sword','step','land','sword']) audio.play(key);
  assert.equal(started.size,5);
  assert.equal([...started].at(-1).offset,banks.shared.clips.sword[0]/1000);
  audio.reset();
  for (const [key,clip] of [['land','hit'],['landHeavy','heavy'],['venomHit','heavy'],['parry','guard']]) {
    audio.play(key);
    audio.play(clip);
    const [outgoing,original] = [...started];
    assert.equal(outgoing.offset,original.offset,key);
    assert.ok(outgoing.playbackRate.value > original.playbackRate.value,key);
    assert.ok(outgoing.output.gain.value < original.output.gain.value,key);
    audio.reset();
  }
  audio.play('HU2');
  audio.play('sword');
  audio.syncFlurries([{kind:'HU2',owner:1}],1);
  assert.equal(started.size,2);
  audio.syncFlurries([{kind:'HU2',owner:2}],1);
  assert.equal(started.size,1);
  assert.equal([...started][0].offset,banks.shared.clips.sword[0]/1000);
  audio.reset();
  audio.play('finish');
  audio.play('hit');
  const [finish,hit] = [...started];
  assert.ok(finish.output.gain.value < hit.output.gain.value / 2);
  audio.reset();
  audio.play('hit');
  audio.play('hit');
  assert.equal(started.size,1);
  time += .25;
  audio.play('hit');
  assert.equal(started.size,2);
  audio.mute();
  assert.equal(started.size,0);

  // stop() also fires ended, but speech must follow natural completion only.
  const wall = globalThis.createSfx({wall:true});
  assert.equal(await wall.enable(),true);
  let spoken = 0;
  const announce = () => spoken++;
  wall.play('victory',announce);
  wall.reset();
  wall.play('victory',announce);
  wall.mute();
  assert.equal(spoken,0);
  assert.equal(await wall.enable(),true);
  wall.play('victory',announce,2.4);
  const [victory] = started;
  assert.equal(victory.when,time+2.4);
  assert.equal(victory.offset,banks.wall.clips.victory[0]/1000);
  assert.equal(spoken,0);
  victory.onended();
  assert.equal(spoken,1);
});
