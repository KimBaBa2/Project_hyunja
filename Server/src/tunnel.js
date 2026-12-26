import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const binary = fileURLToPath(new URL('../.tools/cloudflared.exe',import.meta.url));

// Only expose the phone listener. A replacement tunnel keeps the current Node match.
export function quickTunnel(reconnected, {launch = spawn, onDisconnect = () => {}} = {}) {
  let child, timeout, retry, cancel, stopped = false;
  function open(local) {
    if (stopped) throw new Error('터널 연결이 취소되었습니다.');
    return new Promise((resolve,reject) => {
      cancel = reject;
      let issued = false;
      function attempt() {
        if (stopped) return;
        const proc = child = launch(existsSync(binary) ? binary : 'cloudflared',
          ['tunnel','--no-autoupdate','--url',local],{windowsHide:true,stdio:['ignore','pipe','pipe']});
        let address;
        timeout = setTimeout(()=>proc.kill(),60000);
        proc.once('error',err=>{
          if (err.code === 'ENOENT') {
            stopped = true;
            clearTimeout(timeout);
            reject(new Error('cloudflared 실행 파일을 확인하세요.'));
          }
        });
        proc.once('close',()=>{
          clearTimeout(timeout);
          if (stopped) return;
          if (address) onDisconnect();
          console.warn('인터넷 터널 재연결 대기 중');
          retry = setTimeout(attempt,10000);
        });
        for (const stream of [proc.stdout,proc.stderr]) {
          createInterface({input:stream}).on('line',line=>{
            if (stopped || address || child !== proc) return;
            address = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
            if (!address) return;
            clearTimeout(timeout);
            if (!issued) {
              issued=true;
              cancel=undefined;
              resolve(address);
            } else {
              Promise.resolve().then(()=>reconnected(address)).catch(()=>proc.kill());
            }
          });
        }
      }
      attempt();
    });
  }
  function close() {
    stopped = true;
    clearTimeout(timeout);
    clearTimeout(retry);
    child?.kill();
    cancel?.(new Error('터널 연결이 취소되었습니다.'));
  }
  return {open,close};
}
