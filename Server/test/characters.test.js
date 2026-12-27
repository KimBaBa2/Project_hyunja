import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';

const read = path => readFileSync(new URL(path, import.meta.url));
const art = name => PNG.sync.read(read('../public/' + name + '.png')).data;

test('Unity and web share 72 run and 44 attack frames, including layer order and bottom padding', () => {
  const web = read('../public/characters.png');
  assert.deepEqual(read('../../Assets/Resources/Characters.png.bytes'), web);
  const atlas = PNG.sync.read(web);
  assert.deepEqual([atlas.width, atlas.height], [204, 782]);
  const sorim = art('Abata_run_sorim_1'), hwasan = art('Abata_run_hwassan_2');
  const tang = art('Abata_run_dang_2'), attack = art('Abata_attack_hwassan_2');
  // Frontmost layer first. Compare every output pixel to the original art.
  const fan = art('Abata_attack_dang_2'), fist = art('Abata_attack_sorim_1');
  const rows = [
    [art('sage')], [sorim], [art('Hair_run_sorim_2_2'), sorim],
    [hwasan], [hwasan, art('Hair_run_hwassan_1_1')],
    [art('Hair_run_hwassan_2_3'), hwasan], [hwasan, art('Hair_run_hwassan_3_1')],
    [tang], [tang, art('Hair_run_dang_1_1')],
    [tang, art('Hair_run_dang_2_1')], [art('Hair_run_dang_3_3'), tang],
    [art('Hair_run_sorim_1_2'), sorim],
    [attack], [attack, art('Hair_attack_hwassan_1_1')],
    [art('Hair_attack_hwassan_2_3'), attack], [attack, art('Hair_attack_hwassan_3_1')],
    [fan], [fan, art('Hair_attack_dang_1_1')], [fan, art('Hair_attack_dang_2_1')],
    [art('Hair_attack_dang_3_3'), fan], [fist],
    [art('Hair_attack_sorim_1_1'), fist], [art('Hair_attack_sorim_2_1'), fist]
  ];
  for (const [row, layers] of rows.entries()) {
    for (let frame = 0; frame < 6; frame++) {
      function color(x, y) {
        const width = row < 12 ? 192 : 128;
        if (frame * 32 >= width || x < 0 || x >= 32 || y < 0 || y >= 32) return 0;
        const offset = (y * width + frame * 32 + x) * 4;
        const visible = layers.find(layer => layer[offset + 3]);
        return visible ? visible.readUInt32BE(offset) : 0;
      }
      for (let y = -1; y <= 32; y++) {
        for (let x = -1; x <= 32; x++) {
          const edge = color(x-1,y) || color(x+1,y) || color(x,y-1) || color(x,y+1);
          const expected = color(x,y) || (edge ? 0x211b2bff : 0);
          const offset = ((row * 34 + y + 1) * atlas.width + frame * 34 + x + 1) * 4;
          assert.equal(atlas.data.readUInt32BE(offset), expected,
            'Run npm run bake:characters — row ' + row + ', frame ' + frame + ', pixel ' + x + ',' + y);
        }
      }
    }
  }
});
