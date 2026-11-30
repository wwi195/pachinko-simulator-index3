'use strict';

// eとある魔術の禁書目録3 の確率・振り分け。DOMに依存しない純粋なロジックだけを置く。
// 数値の出典と決め方は docs/spec.md を参照。

// ---- 遊技条件 ----
// 等価（4円/玉）固定。1000円=250玉。
const YEN_PER_BALL = 4;
const SPIN_RATE_OPTIONS = [10, 12, 14, 16, 17.1, 18, 20];
const DEFAULT_SPIN_RATE = 17.1; // ボーダー（docs/spec.md）

function calcSpinCost(spinRate) {
  return 250 / spinRate;
}

// 表示出玉 → 実際の獲得球。15個賞球×10カウントなので、1カウントあたり14個だけ増える（表示×14/15）。
// 1500→1400、3000→2800
function toActualBalls(nominal) {
  return nominal - nominal / 15;
}

// ---- 通常時 ----
// 図柄揃い 1/348 → 出玉オール1500個、50%でLT（ST131回）へ
const P_NORMAL_HIT = 1 / 348;
const FIRST_HIT_BALLS = 1500;
const LT_ENTRY = 0.5;

// 先ローリング：大当たりは必ず先ローリングから来る。
// モードで当選率（信頼度）を選べる：紫 10%／赤 40%（初期値）／金 99%
const FLASH_OPTIONS = ['10', '40', '99'];
const DEFAULT_FLASH = '40';
const FLASH_MODE_NAMES = { '10': '紫', '40': '赤', '99': '金' };

function flashConfidence(option) {
  return Number(option);
}

// 外れなのに先ローリングが出る確率（大当たり ÷ 先ローリング が当選率になるように）
function falseFlashProbability(option) {
  const c = flashConfidence(option);
  return P_NORMAL_HIT * ((100 - c) / c);
}

// 通常時1回転：'hit' / 'false_flash' / 'miss'
function spinNormal(flashOption = DEFAULT_FLASH) {
  const r = Math.random();
  if (r < P_NORMAL_HIT) return 'hit';
  if (r < P_NORMAL_HIT + falseFlashProbability(flashOption)) return 'false_flash';
  return 'miss';
}

function rollLtEntry() {
  return Math.random() < LT_ENTRY;
}

// ---- LT（ST131回＝前半30回＋後半100回＋最終1回転） ----
// 前半 LIMIT BREAK CHANCE 30回：1/99 → 1500個（50%）／超LIMIT BREAK BONUS 3000個+α（50%）
//   超LIMIT BREAK BONUSは、3000個のあと50%ループで1500個ずつ上乗せ
// 後半 とある魔術の最強激突 100回：1/128 → 3000個（100%）
// 最終1回転 LAST CHANCE：1/4 → STリスタート（出玉なし）
// どれで当たってもST131回の頭（前半30回）からやり直し。131回スルーで通常へ
const LT_FIRST_SPINS = 30;
const LT_SECOND_SPINS = 100;
const LT_LAST_SPINS = 1;
const LT_ST = LT_FIRST_SPINS + LT_SECOND_SPINS + LT_LAST_SPINS;
const P_LT_FIRST = 1 / 99;
const P_LT_SECOND = 1 / 128;
const P_LT_LAST = 1 / 4;

const SUPER_LB_SHARE = 0.5;   // 前半の当たりのうち超LIMIT BREAK BONUS
const SUPER_LB_BASE = 3000;
const LB_BALLS = 1500;
const UWANOSE_BALLS = 1500;
const UWANOSE_LOOP = 0.5;     // 上乗せ継続率
const SECOND_BALLS = 3000;

// ST何回転目（1〜131）がどこか：'first' / 'second' / 'last'
function ltPhase(spinNo) {
  if (spinNo <= LT_FIRST_SPINS) return 'first';
  if (spinNo <= LT_FIRST_SPINS + LT_SECOND_SPINS) return 'second';
  return 'last';
}

const LT_PHASE_PROB = { first: P_LT_FIRST, second: P_LT_SECOND, last: P_LT_LAST };

function spinLt(spinNo) {
  return Math.random() < LT_PHASE_PROB[ltPhase(spinNo)] ? 'hit' : 'miss';
}

// 当たりの中身。{ phase, kind, balls }
//   kind: 'lb'（1500）/ 'super_lb'（3000＋上乗せ）/ 'second'（3000）/ 'restart'（出玉なし）
function rollLtBonus(spinNo) {
  const phase = ltPhase(spinNo);
  if (phase === 'first') {
    return Math.random() < SUPER_LB_SHARE
      ? { phase, kind: 'super_lb', balls: SUPER_LB_BASE }
      : { phase, kind: 'lb', balls: LB_BALLS };
  }
  if (phase === 'second') return { phase, kind: 'second', balls: SECOND_BALLS };
  return { phase, kind: 'restart', balls: 0 };
}

// 超LIMIT BREAK BONUSの上乗せ1回分（50%で＋1500、外れたら終了）
function rollUwanose() {
  return Math.random() < UWANOSE_LOOP;
}

// 各区間で当たる確率
function ltFirstHitProbability() {
  return 1 - Math.pow(1 - P_LT_FIRST, LT_FIRST_SPINS);
}
function ltSecondHitProbability() {
  return 1 - Math.pow(1 - P_LT_SECOND, LT_SECOND_SPINS);
}

// トータル継続率（約74.8%）
function ltContinueProbability() {
  const a = ltFirstHitProbability();
  const b = ltSecondHitProbability();
  return 1 - (1 - a) * (1 - b) * (1 - P_LT_LAST);
}

// 初当たり1回がLTに入らずに終わる確率
const P_NO_LT_FROM_HIT = 1 - LT_ENTRY;

// 初当たりまでの回転数の確率
function hitIntervalProbability(n) {
  return {
    atLeast: Math.pow(1 - P_NORMAL_HIT, n - 1),
    within: 1 - Math.pow(1 - P_NORMAL_HIT, n),
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    YEN_PER_BALL,
    SPIN_RATE_OPTIONS,
    DEFAULT_SPIN_RATE,
    calcSpinCost,
    toActualBalls,
    P_NORMAL_HIT,
    FIRST_HIT_BALLS,
    LT_ENTRY,
    FLASH_OPTIONS,
    DEFAULT_FLASH,
    FLASH_MODE_NAMES,
    flashConfidence,
    falseFlashProbability,
    spinNormal,
    rollLtEntry,
    LT_FIRST_SPINS,
    LT_SECOND_SPINS,
    LT_LAST_SPINS,
    LT_ST,
    P_LT_FIRST,
    P_LT_SECOND,
    P_LT_LAST,
    SUPER_LB_SHARE,
    SUPER_LB_BASE,
    LB_BALLS,
    UWANOSE_BALLS,
    UWANOSE_LOOP,
    SECOND_BALLS,
    ltPhase,
    spinLt,
    rollLtBonus,
    rollUwanose,
    ltFirstHitProbability,
    ltSecondHitProbability,
    ltContinueProbability,
    P_NO_LT_FROM_HIT,
    hitIntervalProbability,
  };
}
