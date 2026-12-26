// Only decoded CC0 mixes enter the graph. A phone never fetches audio until opt-in.
globalThis.createSfx = function createSfx({wall}) {
  const limit = wall ? 8 : 5;
  const levels = wall ? [0,.20,.32,.43,.58,.66] : [0,.36,.50,.50,.64,.70];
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
    source.stop();
  }

  function reset() {
    for (const source of active.keys()) stop(source);
    last.clear();
  }

  function mute() {
    version++;
    enabled = false;
    reset();
  }

  function play(key) {
    if (!enabled || ctx.state !== 'running') return;
    const clip = clips.get(key);
    if (!clip) return;
    const {buffer, start, duration, priority} = clip;
    const now = ctx.currentTime;
    const repeat = priority === 4 ? .28 : priority < 3 ? .10 : .065;
    // Sword cuts are already gated by server ticks. Network jitter can put two
    // distinct cuts less than 100 ms apart on the audio clock.
    if (key !== 'sword' && now - (last.get(key) ?? -Infinity) < repeat) return;

    // When the arena is full, yield the oldest low-priority sound first.
    if (active.size >= limit) {
      let lowest = priority, victim;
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
    if (priority <= 2) source.playbackRate.value = .955 + Math.random() * .09;
    const accent = wall && priority < 3 && [...active.values()].some(rank => rank >= 4);
    const trim = key === 'step' ? .52 : wall && ['heal','warn','down'].includes(key) ? .66 : 1;
    gain.gain.value = levels[priority] * trim * (accent ? .48 : 1);
    source.connect(gain).connect(output);
    source.onended = () => {
      active.delete(source);
      source.disconnect();
      gain.disconnect();
    };
    source.start(0, start, duration);
    active.set(source, priority);
    last.set(key, now);
  }

  return {enable, play, reset, mute};
};
