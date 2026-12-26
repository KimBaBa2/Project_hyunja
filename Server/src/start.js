import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { serve } from './server.js';
import { createPortal } from './portal.js';

let tunnel, game, commands, stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  commands?.close();
  game?.close();
  tunnel?.kill();
  process.exitCode = code;
}

function openTunnel(local) {
  const binary = fileURLToPath(new URL('../.tools/cloudflared.exe', import.meta.url));
  return new Promise((resolve, reject) => {
    tunnel = spawn(existsSync(binary) ? binary : 'cloudflared',
      ['tunnel', '--no-autoupdate', '--url', local], {windowsHide:true});
    const timeout = setTimeout(() => reject(new Error('인터넷 주소 발급 시간 초과')), 30000);
    tunnel.once('error', () => {
      clearTimeout(timeout);
      reject(new Error('cloudflared 실행 실패. Server/README.md의 인터넷 시연 준비를 확인하세요.'));
    });
    tunnel.once('exit', () => {
      clearTimeout(timeout);
      if (!stopping) {
        console.error('인터넷 연결이 종료되었습니다.');
        reject(new Error('터널 연결 실패'));
        shutdown(1);
      }
    });
    for (const stream of [tunnel.stdout, tunnel.stderr]) {
      createInterface({input: stream}).on('line', line => {
        const url = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
        if (url) { clearTimeout(timeout); resolve(url); }
        if (/\bERR\b/.test(line)) console.error(line);
      });
    }
  });
}
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());
process.on('exit', () => tunnel?.kill());
try {
  const internet = process.argv.includes('--internet');
  const fullRoster = process.argv.includes('--150');
  const portal = internet ? await createPortal() : undefined;
  if (internet && !portal) console.warn('홈페이지 등록 키가 없어 경기별 직통 QR을 사용합니다.');
  game = await serve({
    portal,
    fullRoster,
    publicOrigin: internet ? process.env.PUBLIC_URL : undefined,
    openTunnel: internet && !process.env.PUBLIC_URL ? openTunnel : null
  });
  if (fullRoster) console.log('150인 배틀로얄 · 150명 등록 후 진행자가 시작하면 5초 뒤 전투' +
    (internet ? '' : ' · 공용 브라우저에서 빈자리 봇 채우기 가능'));
  console.log(game.url.startsWith('https:') ? '인터넷 참가 주소' : '이 PC에서만 사용할 수 있는 테스트 주소', game.url);
  console.log('공용 화면  http://127.0.0.1:8788/  또는 Unity SampleScene 재생  ·  종료 Ctrl+C');
  console.log('PC 브라우저 공용 화면에서 참가 명단을 확인하고 게임 시작을 누르세요.');
  if (process.stdin.isTTY) {
    console.log('경기 종료 후 새 경기를 열려면 이 창에서 N을 입력하고 Enter를 누르세요.');
    commands = createInterface({input:process.stdin, terminal:false});
    commands.on('line', async line => {
      if (line.trim().toLowerCase() !== 'n') return;
      try {
        if (await game.restart()) console.log('새 경기 참가 주소', game.url);
        else console.log('경기가 종료된 후에만 새 경기를 열 수 있습니다.');
      } catch (error) { console.error('새 경기 준비 실패', error.message); }
    });
  }
  if (process.argv.includes('--wall') && process.platform === 'win32') {
    const opener = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Start-Process 'http://127.0.0.1:8788/'"], {windowsHide:true, stdio:'ignore'});
    opener.on('error', () => console.log('브라우저에서 공용 화면 주소를 여세요.'));
  }
} catch (error) {
  console.error(error.message);
  shutdown(1);
}
