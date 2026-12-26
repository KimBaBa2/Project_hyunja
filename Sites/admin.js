const $ = id => document.getElementById(id);
const dialog = document.querySelector('dialog');
const phases = {
  standby:'개설 대기', waiting:'참가 접수 중', countdown:'시작 준비',
  selection:'무공 선택', zone:'구역 선택', battle:'전투 중', finished:'경기 종료'
};
const commands = {standby:'open',waiting:'start',finished:'next'};
const labels = {open:'방 개설',start:'게임 시작',next:'다음 경기 열기',close:'방 닫기'};
let state, poll, busy, pending, queued;
function message(text, error=false) {
  $('message').textContent = text;
  $('message').classList.toggle('error',error);
}
function reset(signedIn=false) {
  state = null;
  dialog.close();
  $('roster').replaceChildren();
  $('phase').textContent = '진행자 전용';
  $('panel').hidden = $('invite').hidden = true;
  $('logout').hidden = !signedIn;
  $('signin').hidden = signedIn;
  $('login').hidden = false;
}
function presets() {
  for (const button of document.querySelectorAll('[data-n]'))
    button.setAttribute('aria-pressed',String(button.dataset.n === $('required').value));
}
function display(s) {
  if (!state || state.round !== s.round || state.phase !== s.phase) {
    $('required').value = s.required;
    presets();
  }
  if (dialog.open && (pending.round !== s.round || (pending.action === 'close' ? !['waiting','finished'].includes(s.phase) : pending.action !== commands[s.phase]) ||
      (pending.action === 'start' && s.count < s.required))) dialog.close();
  state = s;
  $('login').hidden = true;
  $('panel').hidden = $('invite').hidden = $('logout').hidden = false;
  $('phase').textContent = phases[s.phase];
  $('settings').hidden = !['standby','finished'].includes(s.phase);
  $('stats').hidden = $('attendees').hidden = s.phase === 'standby';
  $('count').textContent = s.count;
  $('spectators').textContent = s.spectators;
  const alive = ['battle','finished'].includes(s.phase);
  $('second').textContent = alive ? '생존' : '최소 인원';
  $('number').textContent = alive ? s.alive : s.required;
  const action = commands[s.phase];
  const missing = Math.max(0,s.required - s.count);
  const hints = {
    standby:'경기를 열면 고정 QR로 참가를 받습니다.',
    waiting:missing ? missing+'명이 더 참가하면 시작할 수 있습니다.' : '시작하면 참가 접수가 마감되고 5초 카운트다운이 시작됩니다.',
    countdown:'시작까지 '+s.remaining+'초',
    selection:'이번 선택 마감까지 '+s.remaining+'초',
    zone:'전투 시작까지 '+s.remaining+'초',
    battle:'지금 접속하는 사람은 전투를 관전합니다.',
    finished:s.winner ? '우승자 · '+s.winner : '경기가 종료되었습니다.'
  };
  $('hint').textContent = hints[s.phase];
  $('endRoom').hidden = !['waiting','finished'].includes(s.phase);
  $('endRoom').disabled = false;
  $('command').hidden = !action;
  $('command').disabled = action === 'start' && missing > 0;
  $('command').textContent = labels[action] || '';
  $('empty').hidden = s.roster.length > 0;
  const rows = s.roster.map(p=>{
    const li = document.createElement('li');
    li.textContent = '#'+p.id+'　'+p.nickname;
    const status = document.createElement('span');
    status.textContent = p.online ? '접속 중' : '연결 끊김';
    if (!p.online) status.className = 'away';
    li.append(status);
    return li;
  });
  $('roster').replaceChildren(...rows);
}
async function request(input) {
  const action = input.action;
  if (busy) {
    // A deliberate action wins over the next automatic refresh.
    if (busy === 'status' && action !== 'status') queued = input;
    return;
  }
  clearTimeout(poll);
  busy = action;
  if (action !== 'status') $('command').disabled = $('endRoom').disabled = true;
  let retry = true;
  try {
    const result = await fetch('/api/admin',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input),
      signal:AbortSignal.timeout(7500),redirect:'error',cache:'no-store'
    });
    if (result.status === 401 || result.status === 403) {
      const denied = result.status === 403;
      reset(denied);
      retry = false;
      message(denied ? '관리 권한이 없는 계정입니다. 로그아웃 후 진행자 계정으로 로그인하세요.' :
        '홈페이지 소유자 계정으로 로그인해 주세요.',denied);
      return;
    }
    if (result.status === 409) {
      message('경기 상태가 변경되었습니다. 최신 정보를 확인해 주세요.',true);
      return;
    }
    if (result.status === 503) {
      reset(true);
      message('진행자 로그인 완료 · PC 서버 연결을 기다립니다. Windows에 로그인한 뒤 인터넷 연결이 준비되면 자동으로 갱신됩니다.');
      return;
    }
    if (!result.ok) throw Error();
    display(await result.json());
    message('');
  } catch {
    if (!state) reset();
    $('command').disabled = $('endRoom').disabled = true;
    message('서버 응답을 확인하지 못했습니다. 다음 갱신까지 기다려 주세요.', true);
  } finally {
    busy = false;
    if (queued) {
      const next = queued;
      queued = null;
      request(next);
    } else if (!document.hidden && retry) {
      poll = setTimeout(()=>request({action:'status'}),state ? 2000 : 6000);
    }
  }
}
$('required').oninput = presets;
for (const button of document.querySelectorAll('[data-n]')) button.onclick = () => {
  $('required').value = button.dataset.n;
  presets();
};
$('command').onclick = () => {
  const action = commands[state.phase];
  if (!action) return;
  pending = {round:state.round,action};
  if (action !== 'start') {
    if (!$('required').reportValidity()) return;
    pending.required = $('required').valueAsNumber;
  }
  if (action === 'open') {
    request(pending);
    return;
  }
  $('question').textContent = labels[action];
  $('explain').textContent = action === 'start' ?
    '지금 참가 접수를 마감하고 5초 뒤 무공 선택을 시작할까요?' :
    (action === 'next' ? '이전 경기 결과를 닫습니다. ' : '')+'최소 '+pending.required+'명으로 새 대기실을 열까요?';
  $('confirm').textContent = labels[action];
  dialog.showModal();
};
$('cancel').onclick = () => dialog.close();
$('confirm').onclick = () => {
  dialog.close();
  request(pending);
};
$('endRoom').onclick = () => {
  pending = {round:state.round,action:'close'};
  $('question').textContent = '방 닫기';
  $('explain').textContent = '현재 경기의 참가 명단과 결과를 지우고 모든 연결을 종료할까요? PC 서버는 다음 방을 열 수 있도록 대기합니다.';
  $('confirm').textContent = '방 닫기';
  dialog.showModal();
};
document.addEventListener('visibilitychange',()=>{
  if (document.hidden) clearTimeout(poll);
  else request({action:'status'});
});
window.addEventListener('pageshow',()=>request({action:'status'}));
