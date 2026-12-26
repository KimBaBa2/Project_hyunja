import {test,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {handle} from './worker.mjs';

beforeEach(t => {
  t.mock.method(globalThis,'fetch',async()=>new Response('<input id="nickname">'));
});

const algorithm = {name:'ECDSA',namedCurve:'P-256'};
const keys = await crypto.subtle.generateKey(algorithm,true,['sign','verify']);
const publicKey = Buffer.from(await crypto.subtle.exportKey('raw',keys.publicKey)).toString('hex');
const matchUrl = 'https://match.trycloudflare.com/join/'+'ab'.repeat(12);
const now = Date.now();
const base = {url:matchUrl,mode:'join',start:now,seq:1,signedAt:now};

function setup() {
  let state,etag = 0;
  const env = {ARENA_PUBLIC_KEY:publicKey,BUCKET:{
    async get() {
      if (!state) return null;
      const data = state;
      return {etag:String(etag),json:async()=>JSON.parse(data)};
    },
    async put(key,body,{onlyIf}) {
      if (state ? onlyIf.etagMatches !== String(etag) : onlyIf.etagDoesNotMatch !== '*') return null;
      state = body;
      return {etag:String(++etag)};
    }
  }};
  const call = (path,options) => handle(new Request('https://site.test'+path,options),env,{});
  return {
    async put(fields={},tamper=false) {
      const body = JSON.stringify({...base,...fields});
      const signature = await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,Buffer.from(body));
      const res = await call('/api/match',{method:'PUT',headers:{
        'x-arena-signature':Buffer.from(signature).toString('hex'),'content-length':String(body.length)
      },body:tamper ? body.replace('join','fake') : body});
      return res.status;
    },
    async host(input, cookie='', origin='https://site.test') {
      const body = JSON.stringify(input);
      return call('/api/admin',{method:'POST',body,headers:{cookie,origin,
        'content-type':'application/json','content-length':String(body.length)}});
    },
    async mode() { return (await (await call('/api/match')).json()).mode; },
    async target() { return (await call('/join?url=https://bad.invalid')).headers.get('location'); },
    expire() { state = JSON.stringify({...JSON.parse(state),expires:Date.now()-1}); }
  };
}
test('only signed fresh game URLs can become redirect targets',async()=>{
  const site = setup();
  assert.equal(await site.mode(),'offline');
  assert.equal(await site.target(),'/?closed');
  assert.equal(await site.put({},true),403);
  for (const url of [matchUrl+'?x',matchUrl+'/..',matchUrl.replace('match','evil@match'),
    matchUrl.replace('https','http'),matchUrl.replace('.com','.com.evil.invalid')]) {
    assert.equal(await site.put({url}),400);
  }
  assert.equal(await site.put({start:now-100000,signedAt:now-40000}),400);
  assert.equal(await site.put(),204);
  assert.equal(await site.target(),matchUrl);
  assert.equal(await site.mode(),'join');
  site.expire();
  assert.equal(await site.mode(),'offline');
  assert.equal(await site.target(),'/?closed');
});
test('concurrent writes, round rotation, new servers and shutdown preserve the latest state',async()=>{
  const site = setup();
  await Promise.all([site.put(),site.put({seq:2,mode:'watch'})]);
  assert.equal(await site.mode(),'watch');
  assert.equal(await site.put({seq:2,mode:'offline'}),409);
  const next = matchUrl.replace('ab','cc');
  assert.equal(await site.put({url:next,seq:3}),204);
  assert.equal(await site.target(),next);
  assert.equal(await site.put({start:now-1,seq:42,mode:'offline'}),409);
  assert.equal(await site.put({seq:4,mode:'result'}),204);
  assert.equal(await site.mode(),'result');
  assert.equal(await site.put({seq:5,mode:'offline'}),204);
  assert.equal(await site.target(),'/?closed');
  assert.equal(await site.put({seq:4}),409);
});
test('new address stays hidden until the remote lobby responds',async()=>{
  const site = setup();
  fetch.mock.mockImplementationOnce(async()=>{throw Error('DNS unavailable');});
  assert.equal(await site.put(),503);
  fetch.mock.mockImplementationOnce(async()=>new Response('Starting'));
  assert.equal(await site.put({seq:2}),503);
  assert.equal(await site.mode(),'offline');
  assert.equal(await site.put({seq:3}),204);
  assert.equal(await site.target(),matchUrl);
});

test('standby never exposes the lobby and administrator credentials stay bound to the PC run',async()=>{
  const site=setup();
  const code = 'ab'.repeat(10);
  const login = {action:'login',code};
  const status = {action:'status'};
  assert.equal((await site.host(login)).status,503);
  assert.equal(await site.put({mode:'standby'}),400);
  let calls=0;
  fetch.mock.mockImplementation(async (url,opts)=>{
    if (url.endsWith('/host-ready')) return new Response('ready');
    if (url.includes('/join/')) return new Response('<input id="nickname">');
    calls++;
    if (url!=='https://match.trycloudflare.com/host' || opts.redirect!=='error') return new Response(null,{status:400});
    if (opts.headers.Authorization !== 'Bearer '+code) return new Response(null,{status:401});
    const input=JSON.parse(opts.body);
    if (input.round==='stale') return new Response(null,{status:409});
    return Response.json({phase:'standby',round:'1',roster:[],input});
  });
  const standby={mode:'standby',admin:true};
  assert.equal(await site.put(standby),204);
  assert.equal(await site.mode(),'offline');
  assert.equal(await site.target(),'/?closed');
  assert.equal((await site.host(status)).status,401);
  assert.equal((await site.host(login,'','https://other.test')).status,403);
  assert.equal(calls,0);
  assert.equal((await site.host({...login,code:'00'.repeat(10)})).status,401);
  const response=await site.host(login);
  assert.equal(response.status,200);
  const raw=response.headers.get('set-cookie');
  assert.match(raw,/Path=\/api\/admin; Secure; HttpOnly; SameSite=Strict/);
  const cookie=raw.split(';')[0];
  assert.ok(!(await response.text()).includes(code));
  const open={action:'open',round:'1',required:5};
  assert.equal((await site.host({...open,required:151},cookie)).status,400);
  assert.equal((await site.host({...open,round:'stale'},cookie)).status,409);
  assert.deepEqual((await (await site.host({...open,url:'https://untrusted.test'},cookie)).json()).input,open);
  assert.equal(await site.put({seq:2,admin:true}),204);
  assert.equal(await site.target(),matchUrl);
  assert.equal((await site.host(status,cookie)).status,200);
  assert.match((await site.host({action:'logout'},cookie)).headers.get('set-cookie'),/Max-Age=0/);
  assert.equal(await site.put({...standby,start:now+1,signedAt:now+1}),204);
  assert.equal((await site.host(status,cookie)).status,401);
  site.expire();
  assert.equal((await site.host(login)).status,503);
});
