// Binary battle frame for phones. Node imports this file and the page loads it as a plain script,
// so both ends always share one layout. Names travel as positions in these lists.
const frameModes = ['attack', 'guard', 'evade'];

// Source zero is reserved for environmental hits. Only those rows use
// the top two damage bits to distinguish rocks, swords and clubs.
const hazardKinds = [null,'rock','sword','club'];

// Header 13 bytes, then 12 bytes per fighter and 13 per hit.
function encodeFrame({tick, alive, players, hits}, self, rules) {
  const view = new DataView(new ArrayBuffer(13 + players.length * 12 + hits.length * 13));
  view.setUint32(0, tick);
  view.setUint8(4, alive);
  view.setUint16(5, self.id);
  view.setUint32(7, self.seq);
  view.setUint8(11, players.length);
  view.setUint8(12, hits.length);
  let at = 13;
  for (const p of players) {
    // Ids count lobby visitors, so they can pass 255 even with 150 fighters.
    view.setUint16(at, p.id);
    view.setUint16(at + 2, p.x);
    view.setUint16(at + 4, p.y);
    view.setUint16(at + 6, p.hp);
    // bits: 0-1 strategy, 2 online, 4-6 walk frame, 8-15 augment (0 = none)
    view.setUint16(at + 8, frameModes.indexOf(p.mode) | p.online << 2 | p.walkFrame << 4 |
      rules.augments.findIndex(option => option.id === p.augment) + 1 << 8);
    // Aim fits in 9 bits, followed by poison and up to 63 remaining stun ticks.
    const stun = p.stunUntil > tick ? p.stunUntil-tick : 0;
    view.setUint16(at + 10, (p.aim+1) | p.spraying << 9 | stun << 10);
    at += 12;
  }
  for (const h of hits) {
    view.setUint32(at, h.id);
    view.setUint8(at + 4, tick - h.tick);
    view.setUint16(at + 5, h.from);
    view.setUint16(at + 7, h.to);
    view.setUint16(at + 9, h.from ? h.damage : h.damage | hazardKinds.indexOf(h.kind) << 14);
    view.setUint16(at + 11, h.hp);
    at += 13;
  }
  return view.buffer;
}

// Rebuilds the full state from a frame and the latest info and names messages.
function decodeFrame(data, rules, info, names) {
  // The browser delivers an ArrayBuffer, Node a Buffer that views a larger one.
  const view = new DataView(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength);
  const tick = view.getUint32(0), self = view.getUint16(5);
  const players = [], hits = [];
  let at = 13;
  for (let i = view.getUint8(11); i > 0; i--, at += 12) {
    const id = view.getUint16(at), bits = view.getUint16(at + 8);
    const cue = view.getUint16(at+10);
    const player = {stunUntil:cue>>10 ? tick+(cue>>10) : 0, aim:(cue & 511)-1, spraying:Boolean(cue & 512), id, nickname:names[id], x:view.getUint16(at + 2), y:view.getUint16(at + 4),
      hp:view.getUint16(at + 6), mode:frameModes[bits & 3], online:Boolean(bits & 4),
      walkFrame:bits >> 4 & 7, augment:rules.augments[(bits >> 8) - 1]?.id ?? ''};
    // Only the owner needs a confirmed request number.
    if (id === self) player.seq = view.getUint32(7);
    players.push(player);
  }
  for (let i = view.getUint8(12); i > 0; i--, at += 13) {
    const from = view.getUint16(at+5), raw = view.getUint16(at+9);
    const kind = from ? null : hazardKinds[raw>>14];
    hits.push({id:view.getUint32(at), tick:tick - view.getUint8(at + 4), from,
      to:view.getUint16(at + 7), damage:kind ? raw & 0x3fff : raw, hp:view.getUint16(at + 11),
      ...(kind && {kind})});
  }
  return {...info, type:'state', targetNames:info.targets?.map(id => names[id]),
    tick, alive:view.getUint8(4), players, hits};
}

globalThis.battleFrame = {encodeFrame, decodeFrame};
