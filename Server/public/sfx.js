// Only decoded CC0 mixes enter the graph. A phone never fetches audio until opt-in.
globalThis.createSfx = function createSfx({wall}) {
  const limit = wall ? 8 : 5;
  const levels = wall ? [0,.20,.32,.43,.58,.66] : [0,.36,.50,.50,.64,.70];
  const flurries = new Map();
  const active = new Map(), clips = new Map(), last = new Map();
  let ctx, output, loading, enabled = false, version = 0;

  async function request(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error('Missing audio: ' + path);
    return response;
  }

  async function load() {
    const banks = await (await request('/sfx.json')).json();
    await Promise.all((wall ? [banks.shared, banks.wall] : [banks.shared]).map(async bank => {
      const bytes = await (await request(bank.file)).arrayBuffer();
      const buffer = await ctx.decodeAudioData(bytes);
      for (const [key, [start, duration, priority]] of Object.entries(bank.clips)) {
        clips.set(key, {buffer, start:start/1000, duration:duration/1000, priority});
      }
    }));
    // Reuse the full faded clips. Quicker, quieter outgoing hits stay distinct
    // from damage received without a second download or a hard audio cut.
    clips.set('land', {...clips.get('hit'), rate:1.45, trim:.50});
    clips.set('landHeavy', {...clips.get('heavy'), rate:1.35, trim:.55});
    clips.set('venomHit', {...clips.get('heavy'), rate:1.12, trim:.50});
    clips.set('parry', {...clips.get('guard'), rate:1.33, trim:.85});
    // SU1 ends with a pose. Don't duck real impacts for the closing drum.
    clips.set('finish', {...clips.get('finish'), rate:1, trim:.38, priority:2});
  }

  async function enable() {
    const requestId = ++version;
    try {
      if (!ctx) {
        ctx = new AudioContext();
        output = ctx.createDynamicsCompressor();
        output.threshold.value = -13;
        output.knee.value = 10;
        output.ratio.value = 10;
        output.attack.value = .003;
        output.release.value = .16;
        output.connect(ctx.destination);
      }
      // Resume inside the gesture, before awaiting a network request.
      loading ??= load().catch(error => { loading = null; throw error; });
      await Promise.all([ctx.resume(), loading]);
      if (requestId !== version) return false;
      enabled = ctx.state === 'running';
      return enabled;
    } catch {
      if (requestId === version) mute();
      return false;
    }
  }

  function stop(source) {
    active.delete(source);
    flurries.delete(source);
    source.stop();
  }

  // HU2 may stop early when the target hides or leaves its reach.
  // On the wall the clip represents all casters currently using the skill.
  function syncFlurries(cues, self) {
    if (!flurries.size || cues?.some(c=>c.kind==='HU2' && (wall || c.owner===self))) return;
    const now=ctx.currentTime;
    for (const [source,volume] of flurries) {
      volume.setValueAtTime(volume.value, now);
      volume.linearRampToValueAtTime(0, now+.025);
      source.stop(now+.025);
    }
    flurries.clear();
  }

  let intensity=1, featured;
  function mix(alive,focus,tick,peril,casting) {
    if (!wall) {
      intensity=peril==='last' ? .22 : casting ? .3 : peril==='critical' ? .6 : 1;
      return;
    }
    intensity=focus || casting ? .34 : alive<=2 ? .42 : alive<=8 ? .7 : 1;
    if (focus && focus.seq!==featured && tick-focus.tick<2) play('finish');
    featured=focus?.seq;
  }

  let quietUntil=0;
  function reset() {
    quietUntil=0;
    featured=undefined;
    intensity=1;
    for (const source of active.keys()) stop(source);
    last.clear();
  }

  function mute() {
    version++;
    enabled = false;
    reset();
  }

  function play(key, onComplete, finaleDelay=0) {
    if (!enabled || ctx.state !== 'running') return;
    const clip = clips.get(key);
    if (!clip) return;
    const {buffer, start, duration, priority} = clip;
    const now = ctx.currentTime;
    // Schedule on the audio clock. Cancelling a result must stop even the queued cue.
    const finale=wall && (key==='victory' || key==='result');
    if (finale) {
      reset();
      quietUntil=now+Math.max(.72,finaleDelay);
    } else if (now<quietUntil) return;
    const repeat = priority === 4 || key === 'finish' ? .28 : priority < 3 ? .10 : .065;
    // Confirmed cuts and their impacts are gated by server ticks. Network
    // jitter can put distinct cuts less than 100 ms apart on the audio clock.
    if (!['sword','fist','land','landHeavy','venomHit'].includes(key) &&
        now - (last.get(key) ?? -Infinity) < repeat) return;

    // When the arena is full, yield the oldest low-priority sound first.
    if (active.size >= limit) {
      // A confirmed phone swing can replace an old footstep or weapon tail
      // at the same rank. Don't drop H02's third cut when five voices overlap.
      const swing = !wall && (key === 'sword' || key === 'fist');
      let lowest = swing ? 2 : priority, victim;
      for (const [source, rank] of active) {
        if (rank < lowest) { lowest = rank; victim = source; }
      }
      if (!victim) return;
      stop(victim);
    }
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    // Variation is reserved for repeated movement and impacts, never timed skill cues.
    if (priority <= 2) source.playbackRate.value = clip.rate ?? (.955 + Math.random() * .09);
    const accent = wall && priority < 3 && [...active.values()].some(rank => rank >= 4);
    const trim = key === 'step' ? .52 : wall && ['heal','warn','down'].includes(key) ? .66 : 1;
    const background = wall ? ['step','fist','sword','poison','hit'] : ['step','dodge','dash','stealth'];
    gain.gain.value = levels[priority] * (background.includes(key) ? intensity : 1) *
      (clip.trim ?? trim) * (accent ? .48 : 1);
    source.connect(gain).connect(output);
    if (key==='HU2') flurries.set(source,gain.gain);
    source.onended = () => {
      flurries.delete(source);
      // stop() removes the source first. A cancelled clip also fires ended.
      const completed = active.delete(source);
      source.disconnect();
      gain.disconnect();
      if (completed) onComplete?.();
    };
    source.start(finale ? quietUntil : 0, start, duration);
    active.set(source, priority);
    last.set(key, now);
  }

  return {enable, play, reset, mute, syncFlurries, mix};
};
