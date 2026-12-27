// A phone never fetches audio until opt-in.
globalThis.createSfx = function createSfx({wall, report = () => {}}) {
  const limit = wall ? 8 : 5;
  const levels = wall ? [0,.20,.32,.43,.58,.66] : [0,.36,.50,.50,.64,.70];
  const flurries = new Map();
  const active = new Map(), clips = new Map(), last = new Map();
  const trims = {step:.52, hit:.72, heavy:1.06, count:.8, warn:.8, ...(wall && {heal:.66,down:.66})};
  const lowImpacts = new Set(['heavy','crush','pulse','stun','defeat','SU1','stone','roar']);
  let effects, presence, music, effectLevel = wall ? .85 : 1, musicLevel = .55;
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
    // Reuse existing recordings, preserving their attack and faded tails.
    const variants = {
      danger:['error',1.28,.78,5], pulse:['heavy',.74,.76,3],
      rupture:['burst',1.38,.73,2], shatter:['guard',1.64,.83,2],
      crush:['heavy',.78,1,2], roar:['SU1',.81,.69,2], whirl:['slash',1.5,.72,2],
      mist:['poison',.68,.96,3], stone:['SU1',.73,.8,4],
      deadline:['round',1.42,.6,3], eight:['zone',.68,.87,5],
      four:['result',1.42,.8,5], duel:['battle',.79,.87,5],
      highlight:['finish',1.18,.68,3], cheer:['pick',1.32,.55,3],
      streak:['kill',1.24,.79,3], rally:['shield',1.16,.86,3]
    };
    for (const [key,[base,rate,trim,priority]] of Object.entries(variants)) {
      if (clips.has(base)) clips.set(key,{...clips.get(base),rate,trim,priority});
    }
    // SU1 ends with a pose. Don't duck real impacts for the closing drum.
    clips.set('finish', {...clips.get('finish'), rate:1, trim:.33, priority:2});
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
        const master = ctx.createGain();
        master.gain.value = wall ? .68 : .85;
        output.connect(master);
        master.connect(ctx.destination);
        effects = ctx.createGain();
        effects.gain.value = effectLevel;
        effects.connect(output);
        if (wall) {
          music = globalThis.createArenaMusic?.(ctx,output,report);
          music?.setVolume(musicLevel);
        } else if (ctx.createBiquadFilter) {
          // Bring out the attack on small speakers without boosting deep bass.
          presence = ctx.createBiquadFilter();
          presence.type = 'peaking';
          presence.frequency.value = 1600;
          presence.Q.value = .85;
          presence.gain.value = 3;
          presence.connect(effects);
        }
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

  function levelsChanged(sfx,bgm) {
    effectLevel=sfx;
    musicLevel=bgm;
    if (effects) effects.gain.setTargetAtTime(sfx,ctx.currentTime,.015);
    music?.setVolume(bgm);
  }

  let intensity=1, featured;
  function mix(alive,focus,tick,peril,casting,phase) {
    if (!wall) {
      intensity=peril==='last' ? .22 : casting ? .3 : peril==='critical' ? .6 : 1;
      return;
    }
    if (enabled) music?.update(phase,alive);
    intensity=focus || casting ? .34 : alive<=2 ? .42 : alive<=8 ? .7 : 1;
    if (focus && focus.seq!==featured && tick-focus.tick<2 && (alive>2 || focus.title==='기사회생'))
      play(focus.title==='기사회생' ? 'rally' : ['파죽지세','일거양득'].includes(focus.title) ? 'streak' : 'highlight');
    featured=focus?.seq;
  }

  let quietUntil=0;
  function reset(keepFade=false) {
    if (!keepFade) music?.stop();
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
      reset(true);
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
    source.playbackRate.value = clip.rate ?? (priority <= 2 ? .955 + Math.random() * .09 : 1);
    const accent = wall && priority < 3 && [...active.values()].some(rank => rank >= 4);
    const trim = clip.trim ?? trims[key] ?? 1;
    const background = wall ? ['step','fist','sword','poison','hit'] : ['step','dodge','dash','stealth'];
    gain.gain.value = levels[priority] * (background.includes(key) ? intensity : 1) * trim * (accent ? .48 : 1);
    if (priority>=4 && !finale && effectLevel)
      music?.accent(key==='duel' ? .06 : priority===5 ? .5 : .63, key==='duel' ? .42 : duration);
    source.connect(gain).connect(presence && lowImpacts.has(key) ? presence : effects);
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

  return {enable, play, reset, mute, syncFlurries, mix, levelsChanged, choose:file=>music?.choose(file)};
};
