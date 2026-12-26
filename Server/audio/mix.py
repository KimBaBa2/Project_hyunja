"""Offline edit of credited CC0 recordings. Run from Server with python audio/mix.py."""
import hashlib
import io
import json
import re
import subprocess
import zipfile
from functools import lru_cache
from pathlib import Path

import imageio_ffmpeg
import numpy as np
import soundfile as sf
from scipy import signal

ROOT = Path(__file__).resolve().parent
SRC = ROOT / 'source'
WEB = ROOT.parent / 'public'
RATE = 44100
# Each take in Wareya's archive starts on a 37800-sample grid.
FOLEY = {
    'chain': 'chain a', 'coin': 'chain b', 'cloth': 'clothes', 'clank': 'clank',
    'crack': 'crunchy impacts', 'stomp': 'footsteps 2', 'foot': 'footsteps',
    'clink': 'metal clank', 'draw': 'metal shlunk', 'slide': 'metal slide',
    'fizz': 'potion failure', 'bubble': 'potion success', 'wood': 'rolling sounds',
    'wind': 'swishes',
}
PERCUSSION = {
    'drum': ('BDrumNewhit_v3_rr2_Sum.wav', 373384),
    'conga': ('Conga-HitN_v3_rr1_Sum.wav', 373410),
    'ring': ('vibraring_v1_rr2.wav', 373553),
    'ting': ('Triangle6-HitFM_v2_rr1_Sum.wav', 373542),
    'snap': ('Snare2-HitNS_v6_rr2_Sum.wav', 373471),
}
VSCO = 'https://github.com/sgossner/VSCO-2-CE/blob/52ceb8232052f43e60090dbdccc6eff7d0252ac2'
GAP = 65  # Leave silence between cuts for MP3 filter tails.
ARCHIVE = SRC / 'rpg-foley.zip'


def samples(ms):
    return round(ms * RATE / 1000)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


@lru_cache(None)
def take(name):
    if name == 'gong':
        raw, rate = sf.read(SRC / '56240_91374-hq.mp3')
    elif name in PERCUSSION:
        path = SRC / PERCUSSION[name][0]
        raw, rate = sf.read(path)
    else:
        alias, number = re.fullmatch(r'([a-z]+)(\d+)', name).groups()
        start = int(number) * 37800
        with zipfile.ZipFile(ARCHIVE) as archive:
            audio = io.BytesIO(archive.read(f'foley - {FOLEY[alias]}.wav'))
            raw, rate = sf.read(audio, start=start, frames=37800)
    if rate != RATE:
        raw = signal.resample_poly(raw, RATE, rate, axis=0)
    x = raw.mean(axis=1) if raw.ndim == 2 else raw
    assert max(abs(x)) > .01, name
    # Trim quiet heads, preserving 3 ms before the attack.
    first = np.argmax(abs(x) > .015 * max(abs(x)))
    return x[max(0, first - samples(3)):]


def filter_audio(x, freq, kind):
    return signal.sosfilt(signal.butter(2, freq, kind, fs=RATE, output='sos'), x)


def mix(ms, layers):
    out = np.zeros(samples(ms))
    for layer in layers:
        name, delay, speed, db, *limit = layer.split(':')
        pos = samples(int(delay))
        n = min(samples(int(limit[0]) if limit else ms), len(out) - pos)
        x = signal.resample_poly(take(name), 100, round(float(speed)*100))[:n]
        x = filter_audio(x, 42, 'highpass')
        # Match individual transients before setting the relative layer gain.
        x *= 10**(float(db)/20) / max(abs(x))
        fade = min(len(x)//3, samples(42))
        x[:16] *= np.linspace(0, 1, 16)
        x[-fade:] *= np.linspace(1, 0, fade)**2
        out[pos:pos+len(x)] += x
    out = filter_audio(out, 13900, 'lowpass')
    # Control sharp highs and match short-term energy without raising noise tails.
    rms = np.sqrt(np.max(signal.fftconvolve(out*out, np.ones(samples(80))/samples(80), 'same')))
    out = np.tanh(out * min(.21/rms, 1.45/max(abs(out))))
    out *= min(1, .71/max(abs(out)))
    out[-samples(3):] *= np.linspace(1, 0, samples(3))
    return out


def encode(bank):
    raw = np.zeros(samples(bank[-1][0] + bank[-1][1] + GAP))
    for offset, _, sound in bank:
        start = samples(offset)
        raw[start:start+len(sound)] = sound
    command = [imageio_ffmpeg.get_ffmpeg_exe(), '-loglevel', 'error', '-f', 'f32le',
               '-ar', str(RATE), '-ac', '1', '-i', 'pipe:0', '-map_metadata', '-1',
               '-c:a', 'libmp3lame', '-b:a', '112k', '-write_xing', '1', '-y']
    path = ROOT / 'bank.tmp.mp3'
    subprocess.run(command+[str(path)], input=raw.astype('<f4').tobytes(), check=True)
    filename = 'sfx-' + sha(path)[:12] + '.mp3'
    path.replace(WEB / filename)
    return '/' + filename


def build():
    masters = ROOT / 'wav'
    masters.mkdir(exist_ok=True)
    lines = ['# 효과음 믹스와 출처', '',
             '[재생 조건과 카드 대조표](목록.md) · [편집 수치](layers.txt) · [웹 파일 내 위치](../public/sfx.json)', '',
             '전체를 한 번 재생하는 단발음이다. 우선순위는 1이 가장 낮고 5가 가장 높다. '
             '공통 파일은 공용 화면과 소리를 켠 휴대폰에서, 공용 파일은 진행자 화면에서만 받는다. '
             '어느 쪽에서 실제로 재생하는지는 사건에 따라 달라진다.', '',
             '| 키와 WAV | 장면 | 길이(ms) | 우선순위 | 웹 파일 | 겹친 원음 순서 |',
             '| --- | --- | ---: | ---: | --- | --- |']
    manifest = {}
    banks = {'shared': [], 'wall': []}
    for line in (ROOT/'layers.txt').read_text(encoding='utf-8').splitlines():
        if not line or line.startswith('#'):
            continue
        key, purpose, length, priority, recipe = map(str.strip, line.split('|'))
        ms = int(length)
        group = 'wall' if key in WALL else 'shared'
        clips = manifest.setdefault(group, {'clips': {}})['clips']
        assert key not in clips
        offset = GAP if not banks[group] else sum(banks[group][-1][:2]) + GAP
        layers = recipe.split()
        sound = mix(ms, layers)
        sf.write(masters / (key+'.wav'), sound, RATE, subtype='PCM_16')
        banks[group].append((offset, ms, sound))
        clips[key] = [offset, ms, int(priority)]
        names = ' + '.join(s.split(':')[0] for s in layers)
        scope = '공용' if group == 'wall' else '공통'
        lines.append(f'| [{key}](wav/{key}.wav) | {purpose} | {ms} | {priority} | {scope} | {names} |')
    lines += ['', '## 웹 배포 파일', '']
    for k, bank in banks.items():
        file = encode(bank)
        manifest[k]['file'] = file
        lines.append(f'- [{k}](../public{file}) · {len(bank)}개 · {(WEB / file[1:]).stat().st_size:,}바이트')
    (WEB/'sfx.json').write_text(json.dumps(manifest, separators=(',', ':'))+'\n', encoding='utf-8')
    lines += ['', '## 원음과 제작 근거', '', '2026-12-27에 원작자의 배포 조건과 녹음 설명을 확인했다. '
              '모든 레이어는 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/deed.ko) 녹음에서 잘라 썼다. '
              '생성형 AI, 합성 파형, 배경음악은 사용하지 않았다.', '',
              '### Wareya · RPG Foley', '',
              '[제작자 설명](https://warsong.pages.dev/sounds/rpg/)과 [사용 조건](https://warsong.pages.dev/pages/terms/#creative-commons-zero)에 따르면 '
              '2022년 공개한 이 팩의 소리는 실제 물체 등을 직접 녹음했고 팩 전체에 CC0가 적용된다. '
              '[배포 ZIP](https://warsong.pages.dev/sounds/rpg%20foley.zip)과 [보관본](source/rpg-foley.zip)은 동일하다. '
              '숫자는 0부터 세는 테이크 번호다. 원본에서 37,800 샘플 단위로 분리한다.', '',
              f'ZIP SHA-256 `{sha(ARCHIVE)}`', '', '| 원음 키 | ZIP 안의 WAV |', '| --- | --- |']
    for alias, name in FOLEY.items():
        lines.append(f'| {alias} | foley - {name}.wav |')
    lines += ['', '### Versilian Studios · Sam Gossner · VSCO 2 Community Edition', '',
              f'[원본 프로젝트]({VSCO}/Readme.txt) · [CC0 원문]({VSCO}/LICENSE) · [보관본](source/VSCO-CC0.txt)', '',
              '각 파일의 녹음 설명에 미국 더럼 공연장, 마이크와 연주자가 명시돼 있다. '
              '콩가와 금속 울림은 Sam Gossner, 큰북·트라이앵글·스네어는 Justin B. Belanger가 연주했다.', '',
              '| 키 | 보관본 | 녹음 정보 | 원본 | SHA-256 |','| --- | --- | --- | --- | --- |']
    for key, (filename, uid) in PERCUSSION.items():
        lines.append(f'| {key} | [{filename}](source/{filename}) | [녹음](https://freesound.org/people/sgossner/sounds/{uid}/) | [배포]({VSCO}/Percussion/{filename}) | `{sha(SRC/filename)}` |')
    lines += ['', '### Q.K. · Gong Center Clear', '',
              '[원작자와 CC0 녹음 설명](https://freesound.org/people/Q.K./sounds/56240/)에 따르면 2008년에 '
              '작은 징의 중앙을 직접 쳐서 녹음했다. gong은 해당 작품의 [공개 고음질 MP3](https://cdn.freesound.org/previews/56/56240_91374-hq.mp3)를 '
              '[그대로 보관](source/56240_91374-hq.mp3)해 사용했다.',
              '', f"MP3 SHA-256 `{sha(SRC/'56240_91374-hq.mp3')}`", '',
              '## 재편집', '',
              'Server 폴더에서 Python에 numpy, scipy, soundfile, imageio-ffmpeg를 설치하고 `python audio/mix.py`를 실행한다. '
              '각 레이어는 원음, 시작 지연(ms), 속도 배율, 상대 음량(dB), 선택 길이(ms) 순이다. '
              '앞 무음 제거, 속도 변환, 저역 정리, 페이드와 레이어 합산, 고역 및 피크 조절을 거쳐 '
              '44.1 kHz 모노 16비트 WAV와 112 kbps MP3로 저장한다. 웹 묶음 사이에는 65ms의 여백을 둔다. '
              '매니페스트 각 항목은 시작(ms), 길이(ms), 우선순위다. 재편집 후에는 기존 파일과 신규 파일의 이름을 비교해 미사용 MP3를 확인한다.']
    (ROOT/'믹스.md').write_text('\n'.join(lines)+'\n', encoding='utf-8')


WALL = set('SU3 wallEnd down warn hazard count pick round zone battle victory result'.split())
if __name__ == '__main__':
    build()
