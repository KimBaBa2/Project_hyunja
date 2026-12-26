import {randomBytes} from 'node:crypto';

// A GET issues a round-scoped ticket. Only a connected browser may return
// after the result. Link previews and abandoned loads never consume seats.
export function createAdmission() {
  const pending = new Set(), admitted = new Map(), blocked = new Set(), kicked = new Set();
  let closed = false;

  function entry(token, res, path, secure, full) {
    if (blocked.has(token)) return 'blocked';
    if (closed && !admitted.has(token)) return 'closed';
    if (full) return 'full';
    if (!admitted.has(token) && !pending.has(token)) {
      if (pending.size >= 1024) pending.delete(pending.keys().next().value);
      const fresh = randomBytes(24).toString('base64url');
      pending.add(fresh);
      res.setHeader('Set-Cookie','hyunja='+fresh+'; Path='+path+'; HttpOnly; SameSite=Lax'+(secure ? '; Secure' : ''));
    }
    return 'member';
  }

  return {
    entry, kicked,
    canConnect(token) {
      if (pending.has(token)) {
        if (admitted.size + blocked.size >= 1024) return false;
        pending.delete(token);
        admitted.set(token,{reset:0,count:0});
      }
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
      closed = true;
      pending.clear();
    }
  };
}
