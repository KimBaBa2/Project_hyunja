const title = document.getElementById('entryTitle');
const hint = document.getElementById('entryHint');
if (document.body.hasAttribute('data-full')) {
  title.textContent = '정원이 찼습니다';
  hint.textContent = '참가자와 관전자를 합쳐 최대 150명입니다. 참가를 확정했다면 처음 사용한 브라우저에서 다시 접속해 주세요.';
  const retry = document.createElement('button');
  retry.textContent = '빈자리 다시 확인';
  retry.onclick = () => location.reload();
  hint.after(retry);
} else if (document.body.hasAttribute('data-blocked')) {
  title.textContent = '입장 제한';
  hint.textContent = '진행자가 퇴장 처리했습니다. 이번 경기에는 다시 입장할 수 없습니다.';
} else {
  title.textContent = '경기 종료';
  hint.textContent = '다음 경기가 열리면 같은 방의 QR이나 방 번호로 다시 입장하세요.';
}
