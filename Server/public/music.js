// Shared by the display and opted-in spectators. Music never consumes a combat voice.
globalThis.createArenaMusic = function(ctx, destination, report) {
  const level = ctx.createGain(), duck = ctx.createGain();
  level.connect(duck).connect(destination);
  level.gain.value = 0;
  const cache = new Map();
  const battleTrack = 'epic-boss-battle';
  let target = 0;
  let current, wanted, finalTrack, selected, phase, alive, volume = .55, request = 0;
  let duckUntil = 0, depth = 1;
  function load(track) {
    if (!cache.has(track)) {
      const buffer = fetch('/'+track+'.mp3').then(response => {
        if (!response.ok) throw Error('Missing track');
        return response.arrayBuffer();
      }).then(bytes=>ctx.decodeAudioData(bytes)).catch(error=>{
        cache.delete(track);
        throw error;
      });
      cache.set(track,buffer);
    }
    return cache.get(track);
  }

  function fadeOut(seconds) {
    if (!current) return;
    const {source,gain} = current;
    const now = ctx.currentTime;
    const value = gain.gain.value;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(value,now);
    gain.gain.linearRampToValueAtTime(0,now+seconds);
    source.stop(now+seconds);
    current = null;
  }

  async function switchTo(track) {
    wanted = track;
    if (!track) {
      if (phase==='finished') report('경기 종료');
      else if (!volume) report('배경음 꺼짐');
      fadeOut(phase==='finished' ? .32 : 0);
      return;
    }
    try {
      const buffer = typeof track === 'string' ? await load(track) : track;
      if (track !== wanted || current?.track===track) return;
      const source = ctx.createBufferSource(), gain = ctx.createGain();
      source.buffer = buffer;
      source.loop = true;
      source.connect(gain).connect(level);
      source.onended = () => { source.disconnect(); gain.disconnect(); };
      // Clear the lobby music before the first drum hit fades away.
      const enteringBattle = track===battleTrack && current?.track==='lotus-pond';
      fadeOut(enteringBattle ? .10 : .65);
      const now = ctx.currentTime;
      gain.gain.setValueAtTime(0,now);
      // Boost only the built-in battle loop. The per-phase level and cue ducking still apply.
      const trackGain = track===battleTrack ? 3 : 1;
      gain.gain.linearRampToValueAtTime(trackGain,now+(enteringBattle ? .04 : .85));
      source.start();
      current = {source,gain,track};
      report(track==='lotus-pond' ? 'Lotus Pond' : track===battleTrack ? 'Epic Boss Battle' : '선택한 결승곡');
    } catch {
      if (track !== wanted) return;
      fadeOut(.25);
      report('음악 재생 실패 · 소리를 다시 켜세요');
    }
  }

  function update(nextPhase, count) {
    phase = nextPhase;
    alive = count;
    const battle = phase==='battle';
    const track = !phase || phase==='finished' || !volume ? null :
      !battle ? 'lotus-pond' : alive<=8 && finalTrack ? finalTrack : battleTrack;
    const scale = phase==='zone' ? .13 : !battle ? .36 : alive<=8 ? .28 : .22;
    const next = track ? volume*scale : 0;
    if (target!==next) {
      target=next;
      level.gain.setTargetAtTime(target,ctx.currentTime,.15);
    }
    if (track!==wanted) switchTo(track);
  }

  function accent(factor, duration) {
    const now = ctx.currentTime;
    if (now>=duckUntil || factor<depth) depth = factor;
    duckUntil = Math.max(duckUntil, now+duration);
    duck.gain.cancelScheduledValues(now);
    duck.gain.setTargetAtTime(depth,now,.02);
    duck.gain.setTargetAtTime(1,duckUntil,.16);
  }

  async function choose(file) {
    const id = ++request;
    if (file && file===selected) return;
    try {
      const decoded = file && await ctx.decodeAudioData(await file.arrayBuffer());
      if (request!==id) return;
      selected = file;
      finalTrack = decoded;
      report(file ? '결승곡 준비 완료' : '기본 결승곡 사용');
      update(phase,alive);
    } catch {
      if (request===id) {
        selected = finalTrack = null;
        update(phase,alive);
        report('결승곡을 열 수 없어 기본곡을 사용합니다');
      }
    }
  }
  function stop() {
    update(null,0);
    duckUntil = 0;
    duck.gain.cancelScheduledValues(ctx.currentTime);
    duck.gain.setValueAtTime(1,ctx.currentTime);
    level.gain.cancelScheduledValues(ctx.currentTime);
    level.gain.setValueAtTime(0,ctx.currentTime);
    report('재생 대기');
  }
  return {update,accent,choose,stop, setVolume(value) { volume=value; update(phase,alive); }};
};
