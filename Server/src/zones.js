import { arenaWidth, arenaHeight, clearance } from './arena.js';

export const zoneNames = 'ABCDEF';
// Scale from the shared screen's 960 x 600 layout, keeping wire positions integral.
const scale = arenaWidth/960;
export const minDistance = Math.floor(14*scale);
const centerX = arenaWidth/2, centerY = Math.round(308*scale);

// Clockwise from north. One staggered lattice spans all six sectors, so
// neighbouring sectors never need to negotiate or give up boundary sites.
export function zoneAt(x, y) {
  const dx = x-centerX, dy = y-centerY;
  if (Math.abs(dy)*10 > Math.abs(dx)*11) return dy < 0 ? 'A' : 'D';
  return dx > 0 ? (dy < 0 ? 'B' : 'C') : (dy < 0 ? 'F' : 'E');
}

function mapSites() {
  const sectors = new Map([...zoneNames].map(name => [name, []]));
  const offset = Math.floor(minDistance/2);
  const pitch = Math.ceil(Math.sqrt(minDistance**2 - offset**2));
  const origin = centerY + Math.floor(pitch/2);
  for (let row=Math.ceil(-origin/pitch); origin + row*pitch < arenaHeight; row++) {
    const y = origin + row*pitch;
    for (let x=centerX%minDistance + (row & 1)*offset; x<arenaWidth; x+=minDistance) {
      const depth = clearance(x,y);
      if (depth < minDistance/2) continue;
      const band = Math.floor((depth-minDistance/2)/minDistance);
      const rows = sectors.get(zoneAt(x,y));
      (rows[band] ??= []).push({x,y,band});
    }
  }
  // Start at the middle of each band, then split the widest remaining
  // gap. Reserves continue the same outer-to-inner sequence.
  for (const [zone, rows] of sectors) {
    sectors.set(zone, rows.flatMap(points => {
      points.sort((a,b) => a.x-b.x || a.y-b.y);
      const order = points.splice(Math.floor(points.length/2), 1);
      while (points.length) {
        const distances = points.map(p => Math.min(...order.map(q => (p.x-q.x)**2 + (p.y-q.y)**2)));
        const next = distances.indexOf(Math.max(...distances));
        order.push(...points.splice(next,1));
      }
      return order;
    }));
  }
  return sectors;
}

export const sites = mapSites();

export function density(count, total) {
  if (!count) return 0;
  if (count === 1 || count*24 < total*3) return 1;
  return count*24 <= total*5 ? 2 : 3;
}

export class ZoneSelection {
  queues = new Map([...zoneNames].map(name => [name, new Set()]));
  choices = new Map();

  choose(player, zone) {
    const old = this.choices.get(player);
    if (old === zone) return;
    if (old) this.queues.get(old).delete(player);
    this.queues.get(zone).add(player);
    this.choices.set(player, zone);
  }

  levels(total) {
    return Array.from(this.queues.values(), queue => density(queue.size, total));
  }

  place(players, random = Math.random) {
    const pending = players.filter(p => !this.choices.has(p));
    for (let i=pending.length-1; i>0; i--) {
      const j = Math.floor(random()*(i+1));
      [pending[i],pending[j]] = [pending[j],pending[i]];
    }
    for (const player of pending) {
      const least = Math.min(...Array.from(this.queues.values(), q => q.size));
      const ties = [...zoneNames].filter(name => this.queues.get(name).size === least);
      this.choose(player, ties[Math.floor(random()*ties.length)]);
    }
    for (const [zone, queue] of this.queues) {
      let index = 0;
      for (const player of queue) {
        const {x,y} = sites.get(zone)[index++];
        player.x = x;
        player.y = y;
      }
    }
  }
}
