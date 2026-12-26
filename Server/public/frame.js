// Binary battle frame for phones. Node imports this file and the page loads it as a plain script,
// so both ends always share one layout. Names travel as positions in these lists.
const frameModes = ['attack', 'guard', 'evade'];

// Header 25 bytes, then 12 bytes per fighter and 13 per hit.
function encodeFrame({tick, alive, zone, players, hits}, self, rules) {
  const view = new DataView(new ArrayBuffer(25 + players.length * 12 + hits.length * 13));
  view.setUint32(0, tick);
  view.setUint8(4, alive);
  view.setUint16(5, zone.x);
  view.setUint16(7, zone.y);
  view.setFloat32(9, zone.radius);
  view.setUint16(13, zone.startsIn);
  view.setUint16(15, zone.closesIn);
  view.setUint16(17, self.id);
  view.setUint32(19, self.seq);
  view.setUint8(23, players.length);
  view.setUint8(24, hits.length);
  let at = 25;
  for (const p of players) {
    // Ids count lobby visitors, so they can pass 255 even with 150 fighters.
    view.setUint16(at, p.id);
    view.setUint16(at + 2, p.x);
    view.setUint16(at + 4, p.y);
    view.setUint16(at + 6, p.hp);
    // bits: 0-1 strategy, 2 online, 3 outside, 4-6 walk frame, 8-15 augment (0 = none)
    view.setUint16(at + 8, frameModes.indexOf(p.mode) | p.online << 2 | p.outside << 3 | p.walkFrame << 4 |
      rules.augments.findIndex(option => option.id === p.augment) + 1 << 8);
    // 0 = no telegraph, 1..360 = fixed angle + 1; bit 9 marks a poison pulse.
    view.setUint16(at + 10, (p.aim+1) | p.spraying << 9);
    at += 12;
  }
  for (const h of hits) {
    view.setUint32(at, h.id);
    view.setUint8(at + 4, tick - h.tick);
    view.setUint16(at + 5, h.from);
    view.setUint16(at + 7, h.to);
    view.setUint16(at + 9, h.damage);
    view.setUint16(at + 11, h.hp);
    at += 13;
  }
  return view.buffer;
}

// Rebuilds the full state from a frame and the latest info and names messages.
function decodeFrame(data, rules, info, names) {
  // The browser delivers an ArrayBuffer, Node a Buffer that views a larger one.
  const view = new DataView(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength);
  const tick = view.getUint32(0), self = view.getUint16(17);
  const players = [], hits = [];
  let at = 25;
  for (let i = view.getUint8(23); i > 0; i--, at += 12) {
    const id = view.getUint16(at), bits = view.getUint16(at + 8);
    const cue = view.getUint16(at+10);
    const player = {aim:(cue & 511)-1, spraying:Boolean(cue & 512), id, nickname:names[id], x:view.getUint16(at + 2), y:view.getUint16(at + 4),
      hp:view.getUint16(at + 6), mode:frameModes[bits & 3], online:Boolean(bits & 4), outside:Boolean(bits & 8),
      walkFrame:bits >> 4 & 7, augment:rules.augments[(bits >> 8) - 1]?.id ?? ''};
    // Only the owner needs a confirmed request number.
    if (id === self) player.seq = view.getUint32(19);
    players.push(player);
  }
  for (let i = view.getUint8(24); i > 0; i--, at += 13) {
    hits.push({id:view.getUint32(at), tick:tick - view.getUint8(at + 4), from:view.getUint16(at + 5),
      to:view.getUint16(at + 7), damage:view.getUint16(at + 9), hp:view.getUint16(at + 11)});
  }
  return {...info, type:'state', targetNames:info.targets?.map(id => names[id]),
    tick, alive:view.getUint8(4), players, hits,
    zone:{x:view.getUint16(5), y:view.getUint16(7), radius:view.getFloat32(9),
      startsIn:view.getUint16(13), closesIn:view.getUint16(15)}};
}

globalThis.battleFrame = {encodeFrame, decodeFrame};
