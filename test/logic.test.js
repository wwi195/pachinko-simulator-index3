'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../logic.js');

function withMockRandom(values, fn) {
  const original = Math.random;
  let i = 0;
  Math.random = () => values[Math.min(i++, values.length - 1)];
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

const close = (a, b, eps = 1e-3) => Math.abs(a - b) < eps;

test('実際の獲得球：15個賞球×10カウントは表示×14/15', () => {
  assert.equal(logic.toActualBalls(1500), 1400);
  assert.equal(logic.toActualBalls(3000), 2800);
});

test('通常時 1/348、LT突入 50%', () => {
  assert.ok(close(1 / logic.P_NORMAL_HIT, 348, 1e-9));
  assert.equal(withMockRandom([0.49], () => logic.rollLtEntry()), true);
  assert.equal(withMockRandom([0.51], () => logic.rollLtEntry()), false);
});

test('LT：1〜30回転目は前半、31〜130回転目は後半、131回転目は最終', () => {
  assert.equal(logic.LT_ST, 131);
  assert.equal(logic.ltPhase(30), 'first');
  assert.equal(logic.ltPhase(31), 'second');
  assert.equal(logic.ltPhase(130), 'second');
  assert.equal(logic.ltPhase(131), 'last');
  assert.equal(withMockRandom([0.0100], () => logic.spinLt(1)), 'hit');
  assert.equal(withMockRandom([0.0102], () => logic.spinLt(1)), 'miss');
  assert.equal(withMockRandom([0.0077], () => logic.spinLt(31)), 'hit');
  assert.equal(withMockRandom([0.0079], () => logic.spinLt(31)), 'miss');
  assert.equal(withMockRandom([0.24], () => logic.spinLt(131)), 'hit');
  assert.equal(withMockRandom([0.26], () => logic.spinLt(131)), 'miss');
});

test('LTの当たり：前半は1500か3000+α（半々）、後半は3000、最終はリスタート（出玉なし）', () => {
  assert.deepEqual(withMockRandom([0.2], () => logic.rollLtBonus(5)), { phase: 'first', kind: 'super_lb', balls: 3000 });
  assert.deepEqual(withMockRandom([0.7], () => logic.rollLtBonus(30)), { phase: 'first', kind: 'lb', balls: 1500 });
  assert.deepEqual(logic.rollLtBonus(31), { phase: 'second', kind: 'second', balls: 3000 });
  assert.deepEqual(logic.rollLtBonus(131), { phase: 'last', kind: 'restart', balls: 0 });
});

test('上乗せは50%ループ', () => {
  assert.equal(withMockRandom([0.49], () => logic.rollUwanose()), true);
  assert.equal(withMockRandom([0.51], () => logic.rollUwanose()), false);
});

test('トータル継続率 約75%（前半 約26.3%・後半 約54.3%・最終 25%）', () => {
  assert.ok(close(logic.ltFirstHitProbability(), 0.2626, 0.001));
  assert.ok(close(logic.ltSecondHitProbability(), 0.5436, 0.001));
  assert.ok(close(logic.ltContinueProbability(), 0.7476, 0.001));
});

test('シミュレーションでも継続率が理論値に近い', () => {
  let cont = 0;
  const N = 40000;
  for (let i = 0; i < N; i++) {
    for (let s = 1; s <= logic.LT_ST; s++) {
      if (logic.spinLt(s) === 'hit') { cont++; break; }
    }
  }
  assert.ok(close(cont / N, logic.ltContinueProbability(), 0.015));
});

test('先ローリングの当選率：大当たり ÷ (大当たり＋外れの先ローリング) が選んだモードの当選率になる', () => {
  for (const opt of logic.FLASH_OPTIONS) {
    const p = logic.P_NORMAL_HIT;
    const conf = p / (p + logic.falseFlashProbability(opt));
    assert.ok(close(conf, Number(opt) / 100, 1e-12), opt);
  }
  assert.deepEqual(logic.FLASH_OPTIONS, ['10', '40', '99']);
  assert.equal(logic.DEFAULT_FLASH, '40');
  assert.equal(withMockRandom([0.001], () => logic.spinNormal('40')), 'hit');
  assert.equal(withMockRandom([0.004], () => logic.spinNormal('40')), 'false_flash');
  assert.equal(withMockRandom([0.5], () => logic.spinNormal('40')), 'miss');
});
