import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {Match} from '../src/match.js';
import '../public/sfx-events.js';

const script = readFileSync(new URL('../public/victory-voice.js',import.meta.url),'utf8');
const local = {lang:'ko-KR',localService:true};
const remote = {lang:'ko-KR',localService:false};
function setup() {
  const lines = [];
  const synth = {
    voices:[remote,{lang:'en-US',localService:true},local], cancels:0,
    getVoices() { return this.voices; },
    speak(line) { lines.push(line); },
    cancel() { this.cancels++; }
  };
  const context = {speechSynthesis:synth, SpeechSynthesisUtterance:class {
    constructor(text) { this.text = text; }
  }};
  runInNewContext(script,context);
  return {synth, lines, voice:context.createVictoryVoice()};
}

function finish(nickname, winner = 7) {
  const match = new Match();
  match.join({id:7,nickname});
  match.fillWithBots(42);
  match.tick = 8;
  match.result = {winner,nickname,victoryLine:'화면에만 보이는 대사',reason:winner?'health':'draw'};
  return match.snapshot();
}

test('the spoken name is filtered without changing the result or reading the quote', () => {
  const {voice,lines} = setup();
  for (const [name,expected] of [
    ['★김철수★','김철수'],['  Blue   7🔥','Blue 7'],['별빛','별빛'],['봇 42','봇 42'],
    ['😎🔥',''],['\u1160',''],['시 ★ 발',''],['씨1발',''],['ㅅ\u200bㅂ',''],['Ｆu.cK','']
  ]) {
    const frame = finish(name);
    voice.speak(frame);
    const line = lines.at(-1);
    assert.equal(line.text,expected ? expected+'님의 승리를 축하합니다!' : '우승을 축하합니다!',name);
    assert.equal(frame.result.nickname,name);
    assert.equal(line.voice,local);
    line.onend();
  }
  voice.speak(finish('봇 42',42),.35);
  assert.equal(lines.at(-1).volume,.35);
  assert.equal(lines.at(-1).text,'이런! 인공지능이 승리했습니다!');
});

test('use the current local voice list, never default or remote, and isolate speech errors', () => {
  const {voice,lines,synth} = setup();
  const final = finish('별빛');
  synth.voices = [remote,{lang:'en-US',localService:true}];
  voice.speak(final);
  assert.equal(lines.length,0);
  synth.voices.push(local);
  voice.speak(final);
  assert.equal(lines[0].lang,'ko-KR');
  voice.cancel();
  voice.speak(final);
  lines[0].onend(); // A delayed end must not release the new line.
  voice.cancel();
  voice.cancel();
  assert.equal(synth.cancels,2);
  voice.speak(final);
  lines[2].onerror();
  voice.cancel();
  assert.equal(synth.cancels,2);
  synth.speak = () => { throw new Error('voice unavailable'); };
  assert.doesNotThrow(() => voice.speak(final));
});

test('only new wall wins reach the announcer, including health tiebreaks', () => {
  const {voice,lines} = setup();
  const events = globalThis.createSfxEvents((key,frame)=>{
    if (key === 'victory') voice.speak(frame);
  });
  const final = finish('별빛');
  const battle = {...final,phase:'battle',result:null,tick:7};
  const send = frame => events.update(frame,true);
  send(battle);
  send(final);
  send(final);
  events.reset();
  send(final); // reconnect while the previous result is still displayed
  assert.equal(lines.length,1);
  send(battle);
  send(finish('',0));
  assert.equal(lines.length,1);
  send(battle);
  send(final);
  assert.equal(lines.length,2);
});
