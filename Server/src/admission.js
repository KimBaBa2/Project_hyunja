import {randomBytes, randomInt, timingSafeEqual} from 'node:crypto';
import {isIP} from 'node:net';

// One round, including its spectators. A browser must present a ticket issued here
// and prove knowledge of the room code before any game socket can open.
export function createAdmission(previousCode,codeInUse) {
  let code;
  do { code = String(randomInt(1_000_000)).padStart(6,'0'); } while (code === previousCode || codeInUse?.(code));
  const pending = new Map(), admitted = new Map(), blocked = new Set();
  const kicked = new Set(), sources = new Map();
  let reset = 0, failures = 0;

  function entry(token, res, path, secure, full) {
    if (blocked.has(token)) return 'blocked';
    if (!code && !admitted.has(token)) return 'closed';
    if (full) return 'full';
    if (admitted.has(token)) return 'member';
    if (!pending.has(token)) {
      if (pending.size >= 1024) pending.delete(pending.keys().next().value);
      const fresh = randomBytes(24).toString('base64url');
      pending.set(fresh,0);
      res.setHeader('Set-Cookie','hyunja='+fresh+'; Path='+path+'; HttpOnly; SameSite=Lax'+(secure ? '; Secure' : ''));
    }
    return 'prompt';
  }

  async function verify(req,res,token,origin,isOpen) {
    const end = status => res.writeHead(status).end();
    if (req.headers.origin !== origin || blocked.has(token)) return end(403);
    if (!code || !isOpen()) return end(410);
    if (admitted.has(token)) return end(204);
    if (!pending.has(token)) return end(409);
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return end(415);
    if (Number(req.headers['content-length']) > 64) return end(413);
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({destroyOnReturn:false})) {
      if ((size += chunk.length) > 64) { req.resume(); return end(413); }
      chunks.push(chunk);
    }
    let input;
    try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return end(400); }
    if (!code || !isOpen()) return end(410);
    if (blocked.has(token)) return end(403);
    if (admitted.has(token)) return end(204);
    if (!pending.has(token)) return end(409);
    // Only count incorrect entries, so a venue sharing a NAT can join together.
    const now = Date.now();
    if (now >= reset) {
      reset = now + 30000;
      failures = 0;
      sources.clear();
      for (const id of pending.keys()) pending.set(id,0);
    }
    const ip = req.headers['cf-connecting-ip'];
    const source = typeof ip === 'string' && isIP(ip) ? ip : req.socket.remoteAddress;
    const rejected = sources.get(source) || 0;
    const limited = () => {
      res.setHeader('Retry-After',Math.max(1,Math.ceil((reset-now)/1000)));
      return end(429);
    };
    if (pending.get(token) >= 5 || rejected >= 60 || failures >= 180) return limited();
    if (typeof input?.code !== 'string' || !/^[0-9]{6}$/.test(input.code) ||
        !timingSafeEqual(Buffer.from(input.code),Buffer.from(code))) {
      failures++;
      sources.set(source,rejected+1);
      pending.set(token,pending.get(token)+1);
      return pending.get(token) >= 5 ? limited() : end(401);
    }
    if (admitted.size + blocked.size >= 1024) return end(503);
    pending.delete(token);
    admitted.set(token,{reset:0,count:0});
    return end(204);
  }

  return {
    get code() { return code; },
    entry, verify, kicked,
    canConnect(token) {
      const record = admitted.get(token);
      if (!record) return false;
      const now = Date.now();
      if (now >= record.reset) { record.reset = now+15000; record.count = 0; }
      return ++record.count <= 12;
    },
    revoke(token,id) {
      admitted.delete(token);
      blocked.add(token);
      kicked.add(id);
    },
    expire() {
      code = null;
      pending.clear();
      sources.clear();
    }
  };
}
