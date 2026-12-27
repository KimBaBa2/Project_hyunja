// Only screen.html loads this module. Never send a participant's name to a remote voice.
globalThis.createVictoryVoice = function createVictoryVoice() {
  let synth, current;
  try {
    synth = globalThis.speechSynthesis;
    if (!synth || !globalThis.SpeechSynthesisUtterance) return;
    // Some browsers populate the list asynchronously after the first query.
    synth.getVoices();
  } catch { return; }

  // Only filter the spoken copy. Keep this list separate from registration rules.
  const blocked = ['시발','씨발','시팔','씨팔','ㅅㅂ','ㅆㅂ','병신','ㅂㅅ','개새끼','개새기',
    '지랄','좆','존나','꺼져','엿먹어','느금','니애미','니엄마','fuck','shit','bitch']
    .map(word => word.normalize('NFKC'));

  function announcement({result, players}) {
    if (players.find(p => p.id === result.winner)?.bot) return '이런! 인공지능이 승리했습니다!';
    const name = (result.nickname || '').replace(/\p{Default_Ignorable_Code_Point}/gu,'')
      .replace(/[^\p{L}\p{Nd}\s]/gu,'').normalize('NFKC').trim().replace(/\s+/g,' ');
    const compact = name.replace(/[\s\p{Nd}]/gu,'').toLowerCase();
    if (!name || blocked.some(word => compact.includes(word))) return '우승을 축하합니다!';
    return name + '님의 승리를 축하합니다!';
  }

  function localVoice() {
    try { return synth.getVoices().find(v => v.localService && /^ko(?:[-_]KR)?$/i.test(v.lang)); }
    catch { return null; }
  }

  function speak(frame, volume=1) {
    try {
      const voice = localVoice();
      if (!voice) return;
      const line = new SpeechSynthesisUtterance(announcement(frame));
      line.volume = volume;
      line.voice = voice;
      line.lang = voice.lang;
      line.onend = line.onerror = () => {
        if (current === line) current = null;
      };
      current = line;
      synth.speak(line);
    } catch { current = null; } // Speech failure must not disable game audio.
  }

  function cancel() {
    if (!current) return;
    current = null;
    try { synth.cancel(); } catch { /* The voice may have become unavailable. */ }
  }

  return {speak, cancel, available: () => !!localVoice()};
};
