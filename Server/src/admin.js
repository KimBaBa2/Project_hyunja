import {timingSafeEqual} from 'node:crypto';
import {RULES} from './match.js';
import {portalUrl} from './portal.js';

// Only the signed Site's proxy uses this endpoint. The local screen socket
// and the browser session cookie convey no rights here.
export async function handleHost(req, res, code, execute) {
  const fail = status => res.writeHead(status).end();
  if (req.method !== 'POST') return fail(405);
  if (req.headers.origin !== undefined && req.headers.origin !== portalUrl) return fail(403);
  const bearer = /^Bearer ([0-9a-f]{20})$/.exec(req.headers.authorization || '');
  if (!bearer || !timingSafeEqual(Buffer.from(bearer[1]),Buffer.from(code))) return fail(401);
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return fail(415);
  if (Number(req.headers['content-length']) > 512) return fail(413);

  let command;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({destroyOnReturn:false})) {
      size += chunk.length;
      if (size > 512) {
        req.resume();
        return fail(413);
      }
      chunks.push(chunk);
    }
    command = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { return fail(400); }
  if (!['status','open','start','next'].includes(command?.action)) return fail(400);
  if (command.required !== undefined && (!['open','next'].includes(command.action) ||
      !Number.isInteger(command.required) || command.required < 2 || command.required > RULES.capacity)) return fail(400);
  const state = await execute(command);
  if (!state) return fail(409);
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(state));
}

export function hostStatus(round, state) {
  // Project only public nicknames and attendance, never the full simulation.
  const {required,count,alive,spectators,remaining = 0} = state;
  const phase = state.standby ? 'standby' : state.result ? 'finished' : state.phase;
  const roster = (state.roster || state.players).map(({id,nickname,online}) => ({id,nickname,online}));
  return {round,phase,required,count,alive,spectators,remaining,roster,winner:state.result?.nickname || ''};
}
