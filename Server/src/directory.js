import {randomBytes,randomInt} from 'node:crypto';
import {RULES} from './match.js';

// The per-tab key is a second capability, checked only after host authentication.
// A public room number, invite URL or round token never selects an admin target.
export function createDirectory(base, create) {
  const owners = new Map(), rooms = new Map(), issued = new Set(), codes = new Map();
  const nonce = () => randomBytes(12).toString('hex');
  let stopped = false, opening = 0, currentOrigin;

  function release(slot) {
    rooms.delete(slot.number);
    codes.delete(slot.number);
    slot.arena?.close();
    slot.arena = undefined;
    slot.round = nonce();
  }

  // Reclaim abandoned lobbies without disturbing a live battle or connected phones.
  const sweep = setInterval(()=>{
    for (const [owner,slot] of owners) {
      if (slot.busy || Date.now()-slot.seen < 60*60_000) continue;
      if (slot.arena && !slot.arena.idle) continue;
      release(slot);
      owners.delete(owner);
    }
  },60_000);
  sweep.unref();

  async function manage(command,owner) {
    if (stopped || !/^[0-9a-f]{64}$/.test(owner || '')) return null;
    let slot = owners.get(owner);
    if (!slot) {
      if (command.action !== 'status') return null;
      if (owners.size >= 256) return {limited:true};
      slot = {round:nonce()};
      owners.set(owner,slot);
    }
    slot.seen = Date.now();
    if (slot.busy) return null;
    const standby = async () => ({...await base.manage({action:'status'}),round:slot.round});
    if (!slot.arena && command.action === 'status') return standby();
    slot.busy = true;
    try {
      if (!slot.arena) {
        if (command.action !== 'open' || command.round !== slot.round) return null;
        if (opening + rooms.size >= 16) return {limited:true};
        do { slot.number = String(randomInt(10_000_000,100_000_000)); } while (issued.has(slot.number));
        issued.add(slot.number);
        // Reserve the code synchronously, including while another QR is rendering.
        const reserve = code => {
          for (const used of codes.values()) if (code === used) return true;
          codes.set(slot.number,code);
          return false;
        };
        opening++;
        try {
          slot.arena = await create(slot.number,command.required ?? RULES.capacity,reserve);
        } catch (error) {
          codes.delete(slot.number);
          throw error;
        } finally { opening--; }
        if (stopped) { release(slot); return null; }
        // The public tunnel may have changed while the QR was being generated.
        if (currentOrigin && new URL(slot.arena.url).origin !== currentOrigin)
          slot.arena.reconnectTunnel(currentOrigin);
        rooms.set(slot.number,slot.arena);
        if (rooms.size === 1) base.refreshDisplays();
        return slot.arena.manage({action:'status'});
      }
      const state = await slot.arena.manage(command);
      if (state && command.action === 'close') {
        release(slot);
        return standby();
      }
      return state;
    } finally { slot.busy = false; }
  }

  return {
    manage,
    first:()=>rooms.values().next().value,
    find(id) {
      if (rooms.has(id)) return rooms.get(id);
      for (const arena of rooms.values()) if (arena.lobbyId === id) return arena;
    },
    forRoute(route) {
      if (route.startsWith('/join/'))
        for (const arena of rooms.values()) if (arena.accepts(route)) return arena;
    },
    reconnect(origin) {
      currentOrigin = origin;
      for (const arena of rooms.values()) arena.reconnectTunnel(origin);
    },
    close() {
      stopped = true;
      clearInterval(sweep);
      for (const slot of owners.values()) release(slot);
      owners.clear();
    }
  };
}
