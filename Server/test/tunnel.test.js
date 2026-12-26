import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {setImmediate} from 'node:timers/promises';
import {quickTunnel} from '../src/tunnel.js';

function fixture(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  const children = [], urls = [];
  const launch = (_file,args,opts)=>{
    assert.deepEqual(args,['tunnel','--no-autoupdate','--url','http://127.0.0.1:8787']);
    assert.equal(opts.windowsHide,true);
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.kill = () => {
      if (proc.killed) return;
      proc.killed = true;
      proc.stdout.end();
      proc.stderr.end();
      proc.emit('close',1);
    };
    children.push(proc);
    return proc;
  };
  const tunnel = quickTunnel(url=>urls.push(url),{launch,onDisconnect:()=>urls.push('offline')});
  t.after(tunnel.close);
  const ready = tunnel.open('http://127.0.0.1:8787');
  return {children,urls,tunnel,ready};
}

test('retries initial timeouts, refreshes the address after exit and stops on shutdown', async t=>{
  const {children,urls,tunnel,ready} = fixture(t);
  t.mock.timers.tick(60000);
  assert.equal(children[0].killed,true);
  t.mock.timers.tick(10000);
  children[1].stderr.write('https://first.trycloudflare.com\n');
  assert.equal(await ready,'https://first.trycloudflare.com');
  children[1].kill();
  t.mock.timers.tick(9999);
  assert.equal(children.length,2);
  t.mock.timers.tick(1);
  children[2].stdout.write('https://second.trycloudflare.com\nhttps://extra.trycloudflare.com\n');
  await setImmediate();
  assert.deepEqual(urls,['offline','https://second.trycloudflare.com']);
  tunnel.close();
  t.mock.timers.tick(100000);
  assert.equal(children.length,3);
  assert.equal(children[2].killed,true);
});

test('a missing executable fails explicitly and does not leave a retry timer', async t=>{
  const {children,ready} = fixture(t);
  children[0].emit('error',{code:'ENOENT'});
  children[0].kill();
  await assert.rejects(ready,/cloudflared/);
  t.mock.timers.tick(100000);
  assert.equal(children.length,1);
});
