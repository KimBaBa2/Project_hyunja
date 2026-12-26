const form = document.getElementById('entryForm');
const code = document.getElementById('entryCode');
const enter = document.getElementById('enter');
const message = document.getElementById('entryStatus');

function finish(blocked) {
  document.body.setAttribute(blocked ? 'data-blocked' : 'data-closed','');
  document.getElementById('entryTitle').textContent = blocked ? '입장 제한' : '경기 종료';
  message.textContent = blocked ? '진행자가 퇴장 처리했습니다. 이번 경기에는 다시 입장할 수 없습니다.' :
    '이번 경기의 참가번호는 만료됐습니다. 다음 경기가 열리면 같은 방의 QR로 다시 입장하세요.';
}

function ready() {
  code.disabled = enter.disabled = false;
  enter.textContent = '입장하기';
}

function cooldown(seconds) {
  const until = Date.now() + seconds * 1000;
  message.textContent = '입장 시도가 많습니다. 잠시 후 다시 시도해 주세요.';
  function tick() {
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left > 0) {
      enter.textContent = left + '초 후 다시 시도';
      setTimeout(tick,1000);
    } else {
      message.textContent = '';
      ready();
    }
  }
  tick();
}

if (document.body.hasAttribute('data-blocked')) finish(true);
else if (document.body.hasAttribute('data-closed')) finish(false);
else if (document.body.hasAttribute('data-full')) {
  document.getElementById('entryTitle').textContent = '정원이 찼습니다';
  document.getElementById('entryHint').textContent = '참가자와 관전자를 합쳐 최대 150명입니다. 참가를 확정했다면 처음 사용한 브라우저에서 다시 접속해 주세요.';
  form.hidden = true;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = '빈자리 다시 확인';
  retry.onclick = () => location.reload();
  form.after(retry);
}

window.addEventListener('pagehide',()=>{ code.value = ''; });
form.addEventListener('submit',async event=>{
  event.preventDefault();
  if (enter.disabled) return;
  if (!code.validity.valid) {
    message.textContent = '참가번호는 숫자 6자리입니다.';
    code.focus();
    return;
  }
  code.disabled = enter.disabled = true;
  enter.textContent = '확인 중…';
  message.textContent = '';
  const body = JSON.stringify({code:code.value});
  code.value = '';
  try {
    const response = await fetch(location.pathname,{
      method:'POST',headers:{'Content-Type':'application/json'},body,
      cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)
    });
    if (response.status === 204) return location.reload();
    if (response.status === 403 || response.status === 410) return finish(response.status === 403);
    if (response.status === 429) return cooldown(Number(response.headers.get('Retry-After')) || 10);
    if (response.status === 401) message.textContent = '번호가 일치하지 않습니다. 공용 화면의 참가번호를 확인하세요.';
    else if (response.status === 409) message.textContent = '입장 정보가 만료되었습니다. 새로고침 후 다시 시도하세요.';
    else message.textContent = '입장할 수 없습니다. 현재 경기의 QR을 다시 확인하세요.';
  } catch {
    message.textContent = '서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요.';
  }
  ready();
  code.focus();
});
