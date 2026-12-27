import { readFileSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';

const size = 32, cell = size + 2, frames = 6;
const outline = [0x21, 0x1b, 0x2b, 255];

function read(name, count = frames) {
  const image = PNG.sync.read(readFileSync(new URL('../public/' + name + '.png', import.meta.url)));
  if (image.width !== count * size || image.height !== size)
    throw new Error(name + ' must contain ' + count + ' 32x32 frames');
  return image;
}

const sorim = read('Abata_run_sorim_1');
const hwasan = read('Abata_run_hwassan_2');
const tang = read('Abata_run_dang_2');
// Atlas rows from the top. Layers within a row are ordered back to front.
const attack = read('Abata_attack_hwassan_2', 4);
const fan = read('Abata_attack_dang_2', 4);
const fist = read('Abata_attack_sorim_1', 4);
const rows = [
  [read('sage')],
  [sorim],
  [sorim, read('Hair_run_sorim_2_2')],
  [hwasan],
  [read('Hair_run_hwassan_1_1'), hwasan],
  [hwasan, read('Hair_run_hwassan_2_3')],
  [read('Hair_run_hwassan_3_1'), hwasan],
  [tang],
  [read('Hair_run_dang_1_1'), tang],
  [read('Hair_run_dang_2_1'), tang],
  [tang, read('Hair_run_dang_3_3')],
  [sorim, read('Hair_run_sorim_1_2')],
  [attack],
  [read('Hair_attack_hwassan_1_1', 4), attack],
  [attack, read('Hair_attack_hwassan_2_3', 4)],
  [read('Hair_attack_hwassan_3_1', 4), attack],
  [fan],
  [read('Hair_attack_dang_1_1', 4), fan],
  [read('Hair_attack_dang_2_1', 4), fan],
  [fan, read('Hair_attack_dang_3_3', 4)],
  [fist],
  [fist, read('Hair_attack_sorim_1_1', 4)],
  [fist, read('Hair_attack_sorim_2_1', 4)]
];

const atlas = new PNG({width: frames * cell, height: rows.length * cell});
atlas.data.fill(0);
function bake(layers, row, frame) {
  // Composite the opaque pixel art first. Keep the mask local to this frame.
  const pixels = Buffer.alloc(cell * cell * 4);
  for (const {data:layer, width} of layers) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const src = 4 * (y * width + frame * size + x);
        if (!layer[src + 3]) continue;
        if (layer[src + 3] !== 255) throw new Error('Expected binary alpha in character art');
        layer.copy(pixels, 4 * ((y + 1) * cell + x + 1), src, src + 4);
      }
    }
  }

  const solid = (x, y) => x >= 0 && x < cell && y >= 0 && y < cell &&
    pixels[4 * (y * cell + x) + 3] !== 0;
  for (let y = 0; y < cell; y++) {
    for (let x = 0; x < cell; x++) {
      const dst = 4 * ((row * cell + y) * atlas.width + frame * cell + x);
      const src = 4 * (y * cell + x);
      if (solid(x, y)) pixels.copy(atlas.data, dst, src, src + 4);
      else if (solid(x-1, y) || solid(x+1, y) || solid(x, y-1) || solid(x, y+1))
        atlas.data.set(outline, dst);
    }
  }
}

rows.forEach((layers, row) => {
  for (let frame = 0; frame < layers[0].width / size; frame++) bake(layers, row, frame);
});
const png = PNG.sync.write(atlas, {filterType: 0, deflateStrategy: 0});
writeFileSync(new URL('../public/characters.png', import.meta.url), png);
writeFileSync(new URL('../../Assets/Resources/Characters.png.bytes', import.meta.url), png);
