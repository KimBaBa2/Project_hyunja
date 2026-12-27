"""Unity 시트를 휴대폰용 WebP로 줄인다. Pillow와 NumPy가 필요하다.

사용법 (Server 폴더): python tools/shrink-sheets.py Fan Rain
이름을 생략하면 아래 목록 전체를 다시 만든다.
"""
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from PIL import Image

# 색이 많은 시트는 256색으로 묶는다. 묶은 뒤에는 무손실로 저장해 픽셀 경계가 번지지 않는다.
PALETTE = ['Fan', 'Rain', 'InkSlash', 'PoisonWind', 'PoisonWindStrong',
           'PoisonStack', 'PoisonStackStrong', 'SoulScent', 'SoulScentStrong']
# 자세가 많은 시트는 같은 시점의 칸을 한 줄에 모은다. 픽셀은 바뀌지 않는다.
SWAPPED = {'GuardingQi': 44}


def palette(pixels):
    colors, index, count = np.unique(pixels.reshape(-1, 4), axis=0, return_inverse=True, return_counts=True)
    alpha = colors[:, 3:].astype(np.float32)
    # 투명도를 곱한 색으로 비교해 화면에 보이는 차이를 줄인다.
    seen = np.concatenate([colors[:, :3] * alpha / 255, alpha], 1).astype(np.float32)
    weight = np.sqrt(count)
    picks = [int(np.argmax(weight))]
    far = ((seen - seen[picks[0]]) ** 2).sum(1)
    while len(picks) < min(256, len(colors)):
        picks.append(int(np.argmax(far * weight)))
        far = np.minimum(far, ((seen - seen[picks[-1]]) ** 2).sum(1))
    centers = seen[picks]
    for _ in range(25):
        distance = (seen ** 2).sum(1)[:, None] + (centers ** 2).sum(1)[None] - 2 * seen @ centers.T
        group = distance.argmin(1)
        for i in range(len(centers)):
            if (group == i).any():
                centers[i] = np.average(seen[group == i], axis=0, weights=weight[group == i])
    opacity = np.rint(centers[:, 3:])
    rgb = np.where(opacity > 0, centers[:, :3] / np.maximum(opacity, 1) * 255, 0)
    result = np.clip(np.rint(np.concatenate([rgb, opacity], 1)), 0, 255).astype(np.uint8)[group]
    result[colors[:, 3] == 0] = 0
    return result[index.ravel()].reshape(pixels.shape)


def swap(pixels, size):
    rows, columns = pixels.shape[0] // size, pixels.shape[1] // size
    cells = pixels.reshape(rows, size, columns, size, 4)
    return cells.transpose(2, 1, 0, 3, 4).reshape(columns * size, rows * size, 4)


def shrink(name):
    pixels = np.asarray(Image.open(f'../Assets/Resources/Skill{name}.png.bytes').convert('RGBA'))
    if name in PALETTE:
        pixels = palette(pixels)
    if name in SWAPPED:
        pixels = swap(pixels, SWAPPED[name])
    path = f'public/Skill{name}.webp'
    Image.fromarray(np.ascontiguousarray(pixels)).save(path, 'WEBP', lossless=True, quality=100, method=6)
    return path


if __name__ == '__main__':
    with ProcessPoolExecutor(6) as pool:
        for path in pool.map(shrink, sys.argv[1:] or [*PALETTE, *SWAPPED]):
            print(path)
