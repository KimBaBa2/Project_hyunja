import { portalSigner } from './portal-sign.js';

export const portalUrl = 'https://hyunja-arena.gywkd77.chatgpt.site';

export async function createPortal(sign, request = fetch) {
  const start = Date.now();
  sign ??= await portalSigner();
  if (!sign) return;
  let announced = false, admin = false;
  let url, mode, timer, seq = 0, stopped = false, failed = false;

  async function publish() {
    const current = ++seq;
    const body = JSON.stringify({start,seq:current,url,mode,signedAt:Date.now(),...(admin ? {admin:true} : {})});
    let status;
    try {
      const signature = await sign(body);
      if (current !== seq) return;
      const response = await request(portalUrl + '/api/match', {
        method:'PUT', redirect:'error', signal:AbortSignal.timeout(4000),
        headers:{'X-Arena-Signature':signature, 'Content-Type':'application/json'},
        body
      });
      status = response.status;
      await response.body?.cancel();
    } catch { /* Retry on the next heartbeat without logging credentials. */ }

    // Changes can overtake a slow heartbeat. Only the newest response matters.
    if (current !== seq || stopped) return;
    if (status === 409) {
      stopped = true;
      clearInterval(timer);
      console.warn('다른 서버가 고정 QR을 사용 중입니다. 이 경기에는 직통 주소를 사용하세요.');
    } else if (status === 200 || status === 204) {
      if (failed || !announced) console.log('고정 QR 홈페이지 연결 완료', portalUrl);
      announced = true;
      failed = false;
    } else if (!failed) {
      failed = true;
      console.warn(status === 503 ? '인터넷 대기실 연결 대기 중. 10초마다 다시 확인합니다.' :
        '홈페이지 등록 실패. 10초마다 다시 시도합니다. 공용 화면의 직통 주소를 사용하세요.');
    }
  }

  return {
    update(nextUrl, state, managed = false) {
      admin = managed;
      const nextMode = state.standby ? 'standby' : state.result ? 'result' : state.canJoin ? 'join' : 'watch';
      if (stopped || (nextUrl === url && nextMode === mode)) return;
      url = nextUrl;
      mode = nextMode;
      if (!timer) timer = setInterval(publish, 10000);
      return publish();
    },
    close() {
      if (stopped || !url) return;
      stopped = true;
      clearInterval(timer);
      mode = 'offline';
      return publish();
    }
  };
}
