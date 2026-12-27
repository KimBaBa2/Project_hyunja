import test from 'node:test';
import assert from 'node:assert/strict';
import { Match, RULES, nearby } from '../src/match.js';
import { serve } from '../src/server.js';
import { peer, ticket } from '../tools/peer.js';

const portrait={width:282,height:500};
const ids=s=>s.players.map(p=>p.id).sort((a,b)=>a-b);
function scene(count) {
  const match=new Match();
  for (let i=0;i<count;i++)
    Object.assign(match.join({nickname:'hero'+i}),{x:600,y:400,mode:'guard',augment:'hwasan'});
  return match;
}
function phone(match,viewport=portrait) {
  const self=match.players[0];
  const view=nearby(match.snapshot(),self,false,false,viewport);
  const {encodeFrame,decodeFrame}=globalThis.battleFrame;
  return decodeFrame(encodeFrame(view,self,RULES),RULES,{}, {});
}

test('a fighter past 300 is visible until the edge of the zoomed-out phone',()=>{
  const m=scene(3);
  const [,b,c]=m.players;
  c.x=1250;
  for (const distance of [300,301,340,364,365]) {
    b.x=600+distance;
    assert.deepEqual(ids(phone(m,{width:364,height:571})),distance<=364 ? [1,2] : [1]);
  }
});

test('include centres on all four boundaries, exclude the HUD, and update on re-entry',()=>{
  const m=scene(10);
  // At scale 1 the view is x=459..741 and y=208..604. The HUD is asymmetric.
  [[600,400],[680,400],[459,400],[741,400],[600,208],[600,604],
    [458,400],[742,400],[600,207],[600,605]].forEach(([x,y],i)=>Object.assign(m.players[i],{x,y}));
  assert.deepEqual(ids(phone(m)),[1,2,3,4,5,6]);
  m.players[2].x--;
  m.players[7].x--;
  assert.deepEqual(ids(phone(m)),[1,2,4,5,6,8]);
  assert.deepEqual(ids(phone(m,{width:500,height:230})),[1,2,3,4,7,8]);
});

test('a centre exactly on the edge survives fractional scale and crowd fit',()=>{
  const m=scene(17);
  for (const p of m.players) Object.assign(p,{x:561,y:540});
  Object.assign(m.players[1],{x:331,y:517});
  const viewport={width:472,height:384};
  assert.equal(phone(m,viewport).players.length,17);
  m.players[1].x--;
  assert.equal(phone(m,viewport).players.length,16);
});

test('an on-screen elimination finishes without affecting zoom or sending permanent dead rows',()=>{
  const m=scene(4);
  const [,b,c,d]=m.players;
  b.x=900;
  c.hp=d.hp=0;
  c.x=680;
  d.x=1150;
  m.hits=[c,d].map(p=>({id:p.id,from:1,to:p.id,tick:0,damage:1,hp:0}));
  assert.deepEqual(ids(phone(m)),[1,2,3]);
  m.tick=6;
  assert.deepEqual(ids(phone(m)),[1,2]);
});

test('all visible opponents survive crowd zoom and adding offscreen fighters costs no player rows',()=>{
  for (const n of [17,150]) {
    const m=scene(n);
    m.players.at(-1).y+=80;
    assert.deepEqual(ids(phone(m)),m.players.map(p=>p.id));
    m.players[1].x+=60;
    for (const p of m.players.slice(2)) p.x+=250;
    const state=m.snapshot();
    const view=nearby(state,m.players[0],false,false,portrait);
    assert.deepEqual(ids(view),[1,2]);
    assert.equal(globalThis.battleFrame.encodeFrame(view,m.players[0],RULES).byteLength,19+2*16);
    assert.equal(state.players.length,n);
    assert.equal(nearby(state,m.players[0]).players.length,13); // pre-viewport browser
    assert.equal(nearby(state,{watching:3},false,true,portrait).players.length,n-2);
  }
});

test('a crossing attack or hazard remains visible without its offscreen caster',()=>{
  const m=scene(4);
  m.players[1].x=680;
  m.players[2].x=780;
  m.players[3].x=1100;
  const state=m.snapshot();
  const points=[{x:780,y:400},{x:1100,y:400}];
  state.swings=points.map((p,i)=>({...p,from:i+3,angle:180,reach:108,width:36}));
  state.cues=points.map((p,i)=>({...p,kind:'TU1',owner:i+3}));
  state.cues.push({kind:'H14',owner:3},{kind:'S13',owner:3,x:780,y:400,start:0});
  state.walls=points;
  state.images=points;
  state.hazards=points.map(p=>({...p,kind:'arrow',radius:14,endX:p.x-200,endY:p.y}));
  const view=nearby(state,m.players[0],false,false,portrait);
  assert.deepEqual(ids(view),[1,2]);
  assert.deepEqual(view.cues,[state.cues[0],{kind:'S13',x:780,y:400,start:0}]);
  for (const key of ['swings','walls','images','hazards'])
    assert.deepEqual(view[key],[state[key][0]],key);
});

test('personal hit logs stay independent and preserve order for a shared snapshot',()=>{
  const m=scene(17);
  const state=m.snapshot();
  state.hits=[[1,2],[3,1],[4,5],[0,1],[1,6],[7,2]].map(([from,to],id)=>({id,from,to}));
  for (const player of m.players) {
    const expected=state.hits.filter(h=>h.from===player.id || h.to===player.id).slice(-3);
    assert.deepEqual(nearby(state,player,false,false,portrait).hits,expected);
  }
});

test('viewport belongs to one socket and resets on reconnect',async t=>{
  const m=scene(150);
  m.step=()=>{m.tick++};
  const game=await serve({port:0,screenPort:0,match:m});
  t.after(()=>game.close());
  const cookie=await ticket(game.url);
  const connect=async()=>{
    const client=peer(game.url,cookie,globalThis.battleFrame.protocol);
    await client.ready;
    await client.until(s=>s.players?.length===13);
    return client;
  };
  const resize=(client,size)=>client.ws.send(JSON.stringify({type:'viewport',...size}));
  const a=await connect();
  resize(a,portrait);
  const first=await a.until(s=>s.players?.length===150);
  assert.ok(first.players.some(p=>p.id===first.watching));
  const target=first.watching;
  a.ws.send(JSON.stringify({type:'watch',target}));
  await a.until(s=>s.manual && s.watching===target);
  const others=m.players.filter(p=>p.id!==target);
  for (const p of others) p.x=800;
  others[0].x=680;
  await a.until(s=>s.players?.length===2);
  resize(a,{width:500,height:0});
  assert.equal((await a.until(s=>s.players)).players.length,2);
  resize(a,{width:500,height:230});
  await a.until(s=>s.players?.length===150);
  await a.close();
  const b=await connect();
  resize(b,portrait);
  await b.until(s=>s.players?.length===2);
  await b.close();
});
