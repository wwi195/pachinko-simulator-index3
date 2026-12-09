'use strict';

// eとある魔術の禁書目録3 シミュレーター（画面と状態遷移）。確率は logic.js。
// 流れ：通常時 1/348（必ず先ローリング経由）→ 図柄揃い（1500個）→ 50%でLT（ST131回）／50%で通常へ（時短なし）
// LT：前半 LIMIT BREAK CHANCE 30回（1/99 → 1500個 or 超LIMIT BREAK BONUS 3000個＋上乗せループ）
//     後半 とある魔術の最強激突 100回（1/128 → 3000個）
//     最終1回転 LAST CHANCE（1/4 → STリスタート、出玉なし）
//   当たればST131回の頭からやり直し、131回スルーで通常へ

const LT_NAME = 'LT';

function newLtStats() {
  return {
    totalSpins: 0, hits: 0, ends: 0,
    firstSpins: 0, firstHits: 0, superLb: 0, uwanose: 0, maxSuper: 0,
    secondSpins: 0, secondHits: 0,
    lastTries: 0, restarts: 0,
  };
}

const game = {
  state: 'normal_idle',
  mode: 'normal', // normal / lt
  spinRate: DEFAULT_SPIN_RATE,
  flash: DEFAULT_FLASH,
  mochiDama: 0,
  toushi: 0,
  totalSpins: 0,   // 通常時（玉を使う回転）
  normalSpins: 0,  // 通常時だけ
  currentSpins: 0,
  lastHitSpins: 0, // 最後に通常時へ戻ったときの normalSpins
  normalHitCount: 0,
  ltEntryCount: 0,
  noLtStreak: 0,     // 初当たりでLTに入れなかった連続回数
  lastLtSpins: 0,    // 最後に初当たりからLTに入ったときの通常時回転数
  ltStats: newLtStats(),
  session: null, // 初当たりから通常に戻るまで { hits, nominalBalls, actualBalls, everLt }
  stRemaining: 0,
  pending: {},
  eigyoAlertShown: false,
  detailsExpanded: false,
  shareOpen: false,
  lastRankResult: null,
  hitHistory: [], // [{games, chain}]（新しい順。chain=null は結果待ち、0はLTなし）
  slump: [{ x: 0, y: 0 }],
  log: [],
};

function addLog(text, type = '') {
  game.log.unshift({ text, type });
  if (game.log.length > 50) game.log.pop();
  renderLog();
}

// ---- ランキング ----

const RANK_KEY = 'index3RankingV1';

function loadRanking() {
  try {
    const raw = localStorage.getItem(RANK_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function saveRanking(list) {
  try {
    localStorage.setItem(RANK_KEY, JSON.stringify(list));
  } catch (e) {}
}

function recordRanking(balls, renchan) {
  const list = loadRanking();
  const d = new Date();
  const entry = { balls, renchan, date: `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}` };
  list.push(entry);
  list.sort((a, b) => b.balls - a.balls);
  const trimmed = list.slice(0, 10);
  saveRanking(trimmed);
  return { list: trimmed, entry, madeList: trimmed.includes(entry) };
}

function renderRankingList(list, highlightEntry) {
  if (list.length === 0) return `<div class="rr-label" style="text-align:center;">まだ記録がありません</div>`;
  return list.map((r, i) => {
    const isNew = r === highlightEntry;
    return `<div class="result-row${isNew ? ' rank-new' : ''}">
      <span class="rr-label">${i + 1}位${isNew ? ' 🆕' : ''}</span>
      <span class="rr-val${isNew ? ' gold' : ''}">${r.balls.toLocaleString()}球（${r.renchan}連）<span class="rank-date">${r.date}</span></span>
    </div>`;
  }).join('');
}

function handleShowRanking() {
  setState('ranking_view');
}

function handleRankingBack() {
  setState('normal_idle');
}

// ---- 設定 ----

function handleSpinRateChange(value) {
  game.spinRate = Number(value);
  render();
}

function handleFlashChange(value) {
  game.flash = value;
  render();
}

// ---- 球数・投資（等価：1000円=250玉） ----

function isCompleteBlockingPlay() {
  return Complete.completed && !Complete.ignored;
}

function consumeSpinCost() {
  const cost = calcSpinCost(game.spinRate);
  if (game.mochiDama >= cost) {
    game.mochiDama -= cost;
  } else {
    const shortfall = cost - game.mochiDama;
    const perThousand = 1000 / YEN_PER_BALL;
    const units = Math.ceil(shortfall / perThousand);
    game.toushi += units * 1000;
    game.mochiDama = units * perThousand - shortfall;
  }
  recordSlump();
  Complete.update();
}

function award(nominal) {
  const actual = toActualBalls(nominal);
  game.mochiDama += actual;
  if (game.session) {
    game.session.nominalBalls += nominal;
    game.session.actualBalls += actual;
  }
  return actual;
}

// ---- 通常時 ----

function checkEigyoAlert() {
  if (!game.eigyoAlertShown && game.totalSpins >= 2000) {
    game.eigyoAlertShown = true;
    setState('eigyo_alert');
    return true;
  }
  return false;
}

// 1回転処理。画面が変わるとき true を返す（外れは何も起きず回転数だけ進む）
// 大当たりは必ず先ローリングから来る。外れの先ローリングもある
function runNormalSpin() {
  if (isCompleteBlockingPlay()) return true;
  game.totalSpins++;
  game.normalSpins++;
  game.currentSpins++;
  consumeSpinCost();
  const outcome = spinNormal(game.flash);
  if (outcome === 'miss') return false;

  const interval = game.normalSpins - game.lastHitSpins;
  game.pending = outcome === 'hit'
    ? { isHit: true, interval, toLt: rollLtEntry() }
    : { isHit: false, interval };
  addLog(`${interval}回転で先ローリング！`);
  setState('flash');
  return true;
}

function handleFlashJudge() {
  const p = game.pending;
  if (!p.isHit) {
    addLog('はずれ');
    setState('flash_miss');
    return;
  }
  startSession(p.interval);
  const actual = award(FIRST_HIT_BALLS);
  addLog(`${p.interval}回転で大当たり！ 図柄揃い ＋${actual.toLocaleString()}球`, 'win');
  setState('zugara_hit');
}

function backToNormal() {
  setState('normal_idle');
}

function handleStart() {
  if (isCompleteBlockingPlay()) return;
  if (checkEigyoAlert()) return;
  if (!runNormalSpin()) setState('normal_idle');
}

function autoSpin(count) {
  if (isCompleteBlockingPlay()) return;
  for (let i = 0; i < count; i++) {
    if (checkEigyoAlert()) return;
    if (runNormalSpin()) return;
  }
  setState('normal_idle');
}

function startSession(interval) {
  game.normalHitCount++;
  game.hitHistory.unshift({ games: interval, chain: null });
  game.currentSpins = 0;
  game.session = { hits: 1, nominalBalls: 0, actualBalls: 0, everLt: false };
}

// LTに入らない図柄揃いは単発で終わる：履歴を確定して、LT非突入の連続を数える
function finishSingle() {
  const last = game.hitHistory[0];
  if (last && last.chain === null) last.chain = 0;
  game.noLtStreak++;
}

// ---- 図柄揃い後のLT判定（50%） ----

function handleLtJudge() {
  if (game.pending.toLt) {
    addLog(`${LT_NAME}突入！`, 'rush');
    setState('judge_win');
  } else {
    finishSingle();
    addLog(`${LT_NAME}非突入 → 通常へ`);
    setState('judge_lose');
  }
}

// ---- LT（ST131回＝前半30回＋後半100回＋最終1回転） ----

function ltSpinNo() {
  return LT_ST - game.stRemaining;
}

function enterLt() {
  if (!game.session.everLt) {
    game.session.everLt = true;
    game.ltEntryCount++;
    game.noLtStreak = 0;
    game.lastLtSpins = game.normalSpins;
  }
  game.mode = 'lt';
  game.stRemaining = LT_ST;
  setState('lt_idle');
}

// 1回転処理。画面遷移が起きたら true を返す
function runLtSpin(opts = {}) {
  if (isCompleteBlockingPlay()) return true;
  const s = game.ltStats;
  s.totalSpins++;
  game.stRemaining--;
  const spins = ltSpinNo();
  const phase = ltPhase(spins);
  if (phase === 'first') s.firstSpins++;
  else if (phase === 'second') s.secondSpins++;
  else s.lastTries++;

  if (spinLt(spins) === 'hit') {
    const bonus = rollLtBonus(spins);
    game.stRemaining = LT_ST;
    if (bonus.kind === 'restart') {
      s.restarts++;
      game.pending = { spins, bonus };
      addLog('LAST CHANCE 成功！ STリスタート', 'rush');
      setState('lt_restart');
      return true;
    }
    s.hits++;
    if (phase === 'first') s.firstHits++; else s.secondHits++;
    game.session.hits++;
    const actual = award(bonus.balls);
    game.pending = { spins, bonus, total: bonus.balls, uwanose: 0, uwanoseDone: bonus.kind !== 'super_lb', message: '', history: [`3,000個 獲得（ST${spins}回転目）`] };
    if (bonus.kind === 'super_lb') s.superLb++;
    addLog(`ST${spins}回転目（${PHASE_NAMES[phase]}）で当選！ ${bonus.balls.toLocaleString()}個 ＋${actual.toLocaleString()}球`, 'rush');
    setState('lt_hit');
    return true;
  }
  if (game.stRemaining <= 0) {
    game.pending = { spins };
    addLog('LAST CHANCE 失敗…');
    setState('last_chance_lose');
    return true;
  }
  // 区間の切り替わり（前半→後半、後半→最終）では止める
  if (spins === LT_FIRST_SPINS || spins === LT_FIRST_SPINS + LT_SECOND_SPINS) {
    setState('lt_idle');
    return true;
  }
  if (!opts.silent) {
    setState('lt_idle');
    return true;
  }
  return false;
}

function handleLtSpin() {
  runLtSpin();
}

function handleLtSpin10() {
  for (let i = 0; i < 10; i++) {
    if (runLtSpin({ silent: true })) return;
  }
  setState('lt_idle');
}

// 高速消化：区間（前半30回／後半100回）の終わりまで、区間まるごとなら3秒の速さで1回ずつ消化
function handleLtFast() {
  const phase = ltPhase(ltSpinNo() + 1);
  const phaseLen = phase === 'first' ? LT_FIRST_SPINS : LT_SECOND_SPINS;
  runFastSkip({
    remaining: () => game.stRemaining,
    stopAt: null, // 区間の切り替わりは runLtSpin が止める
    spinMs: FAST_SKIP_FULL_MS / phaseLen,
    spin: () => runLtSpin({ silent: true }),
    toIdle: () => setState('lt_idle'),
  });
}

// スキップ：当たりか、区間の終わりまで一気に回す
function handleLtSkip() {
  if (fastSkipping) return;
  for (;;) {
    if (runLtSpin({ silent: true })) return;
  }
}

// ---- LAST CHANCE：PUSHを押してから約2秒の煽り → 結果 ----
// 画面が暗くなり、心臓の鼓動のように脈打つ輪が広がって、ボタンが震える → 白フラッシュで結果へ
const LAST_CHANCE_HYPE_MS = 2000;
function handleLastChancePush() {
  const btn = document.getElementById('last-push');
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  const screen = btn.closest('.screen');
  screen.classList.add('last-hype');
  const overlay = document.createElement('div');
  overlay.className = 'last-hype-overlay';
  overlay.innerHTML = '<span class="beat"></span><span class="beat b2"></span><span class="beat b3"></span>';
  screen.appendChild(overlay);
  setTimeout(() => {
    if (game.state !== 'lt_idle') return;
    const flash = document.createElement('div');
    flash.className = 'last-hype-flash';
    document.body.appendChild(flash);
    setTimeout(() => flash.remove(), 700);
    runLtSpin();
  }, LAST_CHANCE_HYPE_MS);
}

// ---- 超LIMIT BREAK BONUS：50%ループで1500個ずつ上乗せ ----

function handleUwanose(opts = {}) {
  if (isCompleteBlockingPlay()) return;
  const p = game.pending;
  if (p.uwanoseDone) return;
  const n = p.uwanose + 1;
  if (rollUwanose()) {
    const before = p.total;
    p.total += UWANOSE_BALLS;
    p.uwanose++;
    game.ltStats.uwanose++;
    const actual = award(UWANOSE_BALLS);
    addLog(`上乗せ成功！ ＋${UWANOSE_BALLS.toLocaleString()}個（＋${actual.toLocaleString()}球）→ 合計${p.total.toLocaleString()}個`, 'rush');
    p.message = `<span class="ok">上乗せ${n}回目 成功！</span> <span class="plus">＋1,500個</span>`;
    p.history.unshift(`上乗せ${n}回目：成功 ＋1,500個（合計${p.total.toLocaleString()}個）`);
    p.upAnim = opts.silent ? null : { from: before, to: p.total };
  } else {
    p.uwanoseDone = true;
    game.ltStats.maxSuper = Math.max(game.ltStats.maxSuper, p.total);
    addLog(`上乗せ終了 → 超LIMIT BREAK BONUS 合計${p.total.toLocaleString()}個`);
    p.message = `<span class="ng">上乗せ${n}回目 失敗…</span><br>超LIMIT BREAK BONUS 合計 ${p.total.toLocaleString()}個で終了`;
    p.history.unshift(`上乗せ${n}回目：失敗 → 終了`);
  }
  if (opts.silent) {
    Complete.update();
    return;
  }
  setState('lt_hit');
  playUwanoseAnim();
}

// 「最後まで」：上乗せが止まるまで一気に抽選（最後に成功した分だけ演出）
function handleUwanoseSkip() {
  if (isCompleteBlockingPlay()) return;
  const p = game.pending;
  let last = null;
  while (!p.uwanoseDone && !isCompleteBlockingPlay()) {
    const before = p.total;
    handleUwanose({ silent: true });
    if (p.total > before) last = { from: before, to: p.total };
  }
  p.upAnim = last;
  setState('lt_hit');
  playUwanoseAnim();
}

// 上乗せの瞬間：合計出玉が浮き上がり、「＋1,500」がふわっと出て数字が増える
const UWANOSE_ANIM_MS = 900;
function playUwanoseAnim() {
  const p = game.pending;
  const anim = p.upAnim;
  p.upAnim = null;
  if (!anim) return;
  const num = document.querySelector('#main-screen .payout-num');
  if (!num) return;
  const fmt = (n) => n.toLocaleString();
  const area = num.closest('.payout-area');
  const pop = document.createElement('span');
  pop.className = 'payout-up-pop';
  pop.textContent = `＋${fmt(anim.to - anim.from)}`;
  area.appendChild(pop);
  setTimeout(() => pop.remove(), 1400);
  num.classList.remove('payout-up');
  void num.offsetWidth;
  num.classList.add('payout-up');
  const start = performance.now();
  const textNode = num.firstChild;
  textNode.nodeValue = fmt(anim.from);
  const tick = (now) => {
    const t = Math.min(1, (now - start) / UWANOSE_ANIM_MS);
    const eased = 1 - Math.pow(1 - t, 3);
    if (!num.isConnected) return;
    textNode.nodeValue = fmt(Math.round(anim.from + (anim.to - anim.from) * eased));
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// 131回スルーでLT終了
function endSession() {
  const s = game.session;
  game.ltStats.ends++;
  const last = game.hitHistory[0];
  if (last && last.chain === null) last.chain = s.hits;
  game.lastRankResult = recordRanking(Math.round(s.actualBalls), s.hits);
  addLog(`${LT_NAME}終了 → ${s.hits}連で終了`);
  setState('session_result');
}

function handleSessionEnd() {
  game.mode = 'normal';
  game.session = null;
  game.lastHitSpins = game.normalSpins;
  setState('normal_idle');
}

// ---- 営業終了・退店 ----

function idleStateForMode() {
  if (game.mode === 'lt') return 'lt_idle';
  return 'normal_idle';
}

function handleEigyoHai() {
  setState(idleStateForMode());
}

function handleEigyoIie() {
  setState('taiten_result');
}

function handleTaiten() {
  setState('taiten_result');
}

function resetGame() {
  Complete.reset();
  Object.assign(game, {
    state: 'normal_idle',
    mode: 'normal',
    spinRate: DEFAULT_SPIN_RATE,
    flash: DEFAULT_FLASH,
    mochiDama: 0,
    toushi: 0,
    totalSpins: 0,
    normalSpins: 0,
    currentSpins: 0,
    lastHitSpins: 0,
    normalHitCount: 0,
    ltEntryCount: 0,
    noLtStreak: 0,
    lastLtSpins: 0,
    ltStats: newLtStats(),
    session: null,
    stRemaining: 0,
    pending: {},
    eigyoAlertShown: false,
    detailsExpanded: false,
    shareOpen: false,
    lastRankResult: null,
    hitHistory: [],
    slump: [{ x: 0, y: 0 }],
    log: [],
  });
  renderLog();
  render();
}

// ---- 状態セット & レンダリング ----

function setState(state) {
  game.state = state;
  render();
}

// ---- 大当たり履歴グラフ ----
const HIST_BLOCK = 100;
const HIST_MAX_BLOCKS = 7;
function renderHitGraph() {
  const el = document.getElementById('hist-cols');
  if (!el) return;
  const col = (cls, games, label, idx) => {
    const blocks = Math.min(HIST_MAX_BLOCKS, Math.max(1, Math.ceil(games / HIST_BLOCK)));
    const more = games >= HIST_BLOCK * HIST_MAX_BLOCKS ? '<div class="hist-more">▲</div>' : '';
    return `<div class="hist-col ${cls}">
      <div class="hist-g">${games}</div>${more}
      ${'<div class="hist-block"></div>'.repeat(blocks)}
      <div class="hist-type">${label}</div>
      <div class="hist-idx">${idx}</div>
    </div>`;
  };
  let html = col('now', game.currentSpins, '現在', '');
  game.hitHistory.forEach((h, i) => {
    let cls, label;
    if (h.chain === null) { cls = 'pending'; label = '…'; }
    else if (h.chain >= 1) { cls = h.chain >= 10 ? 'big-chain' : 'rush'; label = `${h.chain}連`; }
    else { cls = 'zugar'; label = '単発'; }
    html += col(cls, h.games, label, i + 1);
  });
  if (game.hitHistory.length === 0) html += '<div class="hist-empty">まだ大当たりがありません</div>';
  el.innerHTML = html;
}

// ---- 差玉推移グラフ ----
// 差玉 = 持ち玉 − 投資玉（投資は4円/玉で玉に換算）。横軸は玉を使った総回転数（通常時）
function currentDiffBalls() {
  return Math.round(game.mochiDama - game.toushi / YEN_PER_BALL);
}
function recordSlump() {
  if (!game.slump) game.slump = [{ x: 0, y: 0 }];
  const y = currentDiffBalls();
  const pts = game.slump;
  const last = pts[pts.length - 1];
  if (last.x === game.totalSpins && last.y === y) return;
  pts.push({ x: game.totalSpins, y });
  if (pts.length > 40000) game.slump = pts.filter((_, i) => i % 2 === 0 || i === pts.length - 1);
}
function slumpNiceStep(range) {
  const raw = range / 4;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}
function renderSlumpGraph() {
  const el = document.getElementById('slump-svg');
  if (!el) return;
  recordSlump();
  const pts = game.slump;
  const W = 360, H = 170, L = 46, R = 8, T = 10, B = 22;
  const maxX = Math.max(100, pts[pts.length - 1].x);
  let minY = 0, maxY = 0;
  pts.forEach((p) => { if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; });
  if (maxY - minY < 1000) { maxY += 500; minY -= 500; }
  const step = slumpNiceStep(maxY - minY);
  minY = Math.floor(minY / step) * step;
  maxY = Math.ceil(maxY / step) * step;
  const sx = (x) => L + (x / maxX) * (W - L - R);
  const sy = (y) => T + (1 - (y - minY) / (maxY - minY)) * (H - T - B);
  let grid = '';
  for (let v = minY; v <= maxY + 1e-9; v += step) {
    const y = sy(v).toFixed(1);
    grid += `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" class="${v === 0 ? 'sl-zero' : 'sl-grid'}"/>`;
    grid += `<text x="${L - 4}" y="${(+y + 3).toFixed(1)}" class="sl-ylab">${v.toLocaleString()}</text>`;
  }
  const xStep = slumpNiceStep(maxX);
  for (let v = 0; v <= maxX + 1e-9; v += xStep) {
    const anchor = sx(v) > W - R - 16 ? ' style="text-anchor:end"' : '';
    grid += `<text x="${sx(v).toFixed(1)}" y="${H - 6}" class="sl-xlab"${anchor}>${v.toLocaleString()}</text>`;
  }
  const maxPts = (W - L - R) * 2;
  const stride = Math.max(1, Math.floor(pts.length / maxPts));
  const line = pts.filter((_, i) => i % stride === 0 || i === pts.length - 1)
    .map((p) => `${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
  const cur = pts[pts.length - 1];
  const cls = cur.y >= 0 ? 'plus' : 'minus';
  const zeroOff = Math.min(1, Math.max(0, (sy(0) - T) / (H - T - B))).toFixed(4);
  el.innerHTML = `<defs><linearGradient id="sl-grad" gradientUnits="userSpaceOnUse" x1="0" y1="${T}" x2="0" y2="${H - B}">
      <stop offset="${zeroOff}" stop-color="#2e9e5e"/><stop offset="${zeroOff}" stop-color="#d64545"/>
    </linearGradient></defs>
    ${grid}
    <polyline points="${line}" class="sl-line" stroke="url(#sl-grad)"/>
    <circle cx="${sx(cur.x).toFixed(1)}" cy="${sy(cur.y).toFixed(1)}" r="3" class="sl-dot ${cls}"/>`;
  document.getElementById('slump-now').innerHTML =
    `現在 <b class="${cls}">${cur.y >= 0 ? '+' : ''}${cur.y.toLocaleString()}玉</b>（${game.totalSpins.toLocaleString()}回転）`;
}

function render() {
  renderHeader();
  renderModeBadge();
  renderMainScreen();
  renderLtStats();
  renderHitGraph();
  renderSlumpGraph();
  Complete.update();
}

function handleToggleDetails() {
  game.detailsExpanded = !game.detailsExpanded;
  render();
}

function renderHeader() {
  const mochiInt = Math.floor(game.mochiDama);
  document.getElementById('mochi-dama').textContent = mochiInt.toLocaleString();
  document.getElementById('toushi-value').textContent = game.toushi.toLocaleString();

  const shuushi = Math.round(mochiInt * YEN_PER_BALL) - game.toushi;
  const shuushiEl = document.getElementById('shuushi-value');
  shuushiEl.textContent = (shuushi >= 0 ? '+' : '') + shuushi.toLocaleString();
  shuushiEl.className = 'money-value ' + (shuushi >= 0 ? 'green' : 'red');
  document.getElementById('current-spins').textContent = game.currentSpins.toLocaleString();
  document.getElementById('total-spins-disp').textContent = game.totalSpins.toLocaleString();

  const esupLabel = document.getElementById('esup-label');
  const esupValue = document.getElementById('rush-count');
  if (game.mode === 'lt') {
    esupLabel.textContent = 'ST残り';
    esupValue.textContent = `${game.stRemaining}回`;
  } else {
    esupLabel.textContent = '残り';
    esupValue.textContent = '－';
  }

  document.getElementById('total-hit-count').textContent =
    (game.normalHitCount + game.ltStats.hits) + '回';
  document.getElementById('normal-first-hit').textContent = game.normalHitCount + '回';
  document.getElementById('normal-first-prob').textContent = game.normalHitCount > 0 && game.normalSpins > 0
    ? '1/' + Math.round(game.normalSpins / game.normalHitCount).toLocaleString()
    : '1/―';

  document.getElementById('rush-entry-count').textContent = game.ltEntryCount + '回';
  const rate = game.normalHitCount > 0 ? Math.round(game.ltEntryCount / game.normalHitCount * 100) : 0;
  document.getElementById('rush-entry-info').textContent = `(突入率 ${rate}%)`;

  document.getElementById('hrow2-detail').style.display = game.detailsExpanded ? 'flex' : 'none';
  document.getElementById('details-toggle').textContent = game.detailsExpanded ? '詳細▴' : '詳細▾';
}

function renderModeBadge() {
  const el = document.getElementById('mode-badge');
  if (game.mode === 'lt') {
    el.textContent = `${LT_NAME}中`;
    el.className = 'rush';
  } else {
    el.textContent = '通常時';
    el.className = '';
  }
}

function renderMainScreen() {
  document.getElementById('main-screen').innerHTML = buildScreen(game.state);
}

function tenThousandYenSpins() {
  return game.spinRate * 10;
}

// ---- 理論出玉率（＝千円あたり回転数 ÷ ボーダー）----
// 等価・実質出玉ベース。100%を超えれば理論上プラス、下回れば理論上マイナス
const BORDER_SPIN_RATE = 17.13;
function theoryRateHtml(rate = game.spinRate) {
  const pct = rate / BORDER_SPIN_RATE * 100;
  const cls = pct >= 100 ? 'plus' : 'minus';
  return `<p class="theory-rate">理論出玉率 <b class="${cls}">約${pct.toFixed(1)}%</b><span>（ボーダー 約${BORDER_SPIN_RATE.toFixed(1)}回転）</span></p>`;
}

function spinRateOptionsHtml() {
  return SPIN_RATE_OPTIONS.map((rate) => {
    const note = rate === DEFAULT_SPIN_RATE ? '（ボーダー）' : '';
    return `<option value="${rate}" ${rate === game.spinRate ? 'selected' : ''}>${rate}回転${note}</option>`;
  }).join('');
}

function flashOptionsHtml() {
  return FLASH_OPTIONS.map((opt) => {
    const label = `${FLASH_MODE_NAMES[opt]}（当選率${opt}%）`;
    return `<option value="${opt}" ${opt === game.flash ? 'selected' : ''}>${label}</option>`;
  }).join('');
}

// 先ローリングの表示：モードの色（紫・赤・金）の枠
const SAKI_CLASSES = { '10': 'purple', '40': 'red', '99': 'gold' };
function sakiHtml() {
  return `<div class="roll-box ${SAKI_CLASSES[game.flash]}"><span>先ローリング！</span></div>`;
}

function flashLabel() {
  return `${FLASH_MODE_NAMES[game.flash]}（当選率${game.flash}%）`;
}

// ---- 出現率の表示 ----
function pctText(prob) {
  const pct = prob * 100;
  return pct >= 1 ? pct.toFixed(1) : pct >= 0.01 ? pct.toFixed(2) : pct.toPrecision(2);
}
function rareText(prob) {
  return prob * 100 < 1 ? `<br>約${Math.round(1 / prob).toLocaleString()}回に1回の割合です` : '';
}
function rareNote(html) {
  return `<p class="rare-note">${html}</p>`;
}

// 初当たりのハマり：1000回転超・50回転以内は出現率を表示
function hitIntervalProbHtml(n) {
  if (n > 1000) {
    const p = hitIntervalProbability(n).atLeast;
    return rareNote(`${n.toLocaleString()}回転以上ハマる確率 ${pctText(p)}%${rareText(p)}`);
  }
  if (n <= 50) {
    const p = hitIntervalProbability(n).within;
    return rareNote(`${n}回転以内に当たる確率 ${pctText(p)}%${rareText(p)}`);
  }
  return '';
}

// 初当たりでLTに入れなかった連続（5回連続目から）
const NO_LT_STREAK_NOTICE_MIN = 5;
function noLtStreakNoticeHtml() {
  const n = game.noLtStreak;
  if (n < NO_LT_STREAK_NOTICE_MIN) return '';
  const p = Math.pow(P_NO_LT_FROM_HIT, n);
  const hamari = game.normalSpins - game.lastLtSpins;
  return rareNote(`${LT_NAME}非突入　${n}回連続中<br>発生率 ${pctText(p)}%${rareText(p)}<br>前回の${LT_NAME}突入から ${hamari.toLocaleString()}回転ハマり`);
}

const PHASE_NAMES = { first: 'LIMIT BREAK CHANCE', second: 'とある魔術の最強激突', last: 'LAST CHANCE' };
const pct1 = (p) => Math.round(p * 1000) / 10;
const P_LT_DISPLAY = `ST${LT_ST}回 トータル継続率 約${pct1(ltContinueProbability())}%<br>`
  + `前半${LT_FIRST_SPINS}回 1/99（約${pct1(ltFirstHitProbability())}%）／後半${LT_SECOND_SPINS}回 1/128（約${pct1(ltSecondHitProbability())}%）／最終 1/4`;

// LT中の画面（区間ごと）
function ltIdleScreen() {
  const no = ltSpinNo(); // これまでに回した回数（0〜130）
  const phase = ltPhase(no + 1);
  // ST残り回数を大きく。少なくなるほど色が濃く・赤く、残り10回からは脈打つ
  const left = game.stRemaining;
  const urgency = left <= 1 ? 'last' : left <= 10 ? 'danger' : left <= 30 ? 'warn' : '';
  const stBig = `<div class="st-left ${urgency}">
      <span class="st-left-label">ST残り</span>
      <span class="st-left-num" id="st-remaining-num">${left}</span>
      <span class="st-left-unit">回</span>
    </div>`;
  const head = `${stBig}
    <p class="chain-label">${game.session.hits}連チャン中</p>
    <p class="rush-sub">獲得出玉 <span>${game.session.nominalBalls.toLocaleString()}</span> 個</p>`;
  const foot = `<p class="prob-hint">${P_LT_DISPLAY}</p>
    ${shareTabHtml('lt')}
    <button class="btn-taiten" onclick="handleTaiten()">退店する</button>`;

  if (phase === 'last') {
    return `<div class="screen phase-last">
      <p class="yodel-label">LAST CHANCE<span class="yodel-sub">（最終1回転）</span></p>
      ${head}
      <p class="rush-phase last">成功でSTリスタート（1/4）</p>
      <button class="gasha-button last" id="last-push" onclick="handleLastChancePush()">PUSH</button>
      ${foot}
    </div>`;
  }
  const isFirst = phase === 'first';
  const phaseLeft = isFirst ? LT_FIRST_SPINS - no : LT_FIRST_SPINS + LT_SECOND_SPINS - no;
  return `<div class="screen phase-${phase}">
    <p class="yodel-label">${PHASE_NAMES[phase]}<span class="yodel-sub">（${isFirst ? '前半' : '後半'}${isFirst ? LT_FIRST_SPINS : LT_SECOND_SPINS}回）</span></p>
    ${head}
    <p class="rush-phase ${phase}">${isFirst ? '前半' : '後半'} 残り${phaseLeft}回（${isFirst ? '1/99' : '1/128'}）</p>
    <p class="phase-note">${isFirst ? '当たれば50%で超LIMIT BREAK BONUS（3000個＋上乗せループ）' : '当たりは出玉オール3000個'}</p>
    <div class="rush-spin-btns grid4">
      <button class="btn-rush-spin" onclick="handleLtSpin()">1回転</button>
      <button class="btn-rush-spin skip" onclick="handleLtFast()">高速消化</button>
      <button class="btn-rush-spin" onclick="handleLtSpin10()">10回転</button>
      <button class="btn-rush-spin skip" onclick="handleLtSkip()">スキップ</button>
    </div>
    ${foot}
  </div>`;
}

// ボーナスの振り分け（そのボーナスが選ばれる割合）を表示する
function shareNote(text) {
  return `<p class="share-note">振り分け ${text}</p>`;
}

// ---- 「当たったときの振り分け」タブ（タッチで開閉。普段は閉じておく） ----
const SHARE_TABLES = {
  zugara: {
    title: '図柄揃い（1500個）のあと',
    rows: [[`${LT_NAME}突入（ST131回）`, '50%'], ['通常へ（時短なし）', '50%']],
    note: '',
  },
  lt: {
    title: `${LT_NAME}中の当たり`,
    rows: [
      ['前半30回：超LIMIT BREAK BONUS 3000個＋α', '50%'],
      ['前半30回：LIMIT BREAK BONUS 1500個', '50%'],
      ['後半100回：3000個', '100%'],
      ['最終1回転：STリスタート（出玉なし）', '100%'],
    ],
    note: '超LIMIT BREAK BONUSは50%ループで1500個ずつ上乗せ。どれも当たればST131回の頭からやり直し、131回スルーで終了',
  },
};

function handleToggleShare() {
  game.shareOpen = !game.shareOpen;
  render();
}

function shareTabHtml(key) {
  const t = SHARE_TABLES[key];
  const body = game.shareOpen
    ? `<div class="share-tab-body">
        <p class="share-tab-title">${t.title}</p>
        ${t.rows.map(([k, v]) => `<div class="share-tab-row"><span>${k}</span><span>${v}</span></div>`).join('')}
        ${t.note ? `<p class="share-tab-note">${t.note}</p>` : ''}
      </div>`
    : '';
  return `<div class="share-tab">
    <button class="share-tab-btn" type="button" onclick="handleToggleShare()">${game.shareOpen ? '▲' : '▼'} 当たったときの振り分け</button>
    ${body}
  </div>`;
}

// 10R=1500個。3000以上は「10R×◯」も添える
function roundsText(nominal) {
  return nominal >= 3000 ? `<p class="judge-label">10R×${nominal / 1500}</p>` : '';
}

// 「1500ボーナス！」と大きく出し、下に小さく（実質獲得 1,400）
function bonusBox(label, nominal, cls = 'standard', sub = '') {
  return `<div class="vibun-box rush-box">
    ${label ? `<p class="bonus-label">${label}</p>` : ''}
    <p class="bonus-main ${cls}">${nominal}ボーナス！</p>
    <p class="bonus-sub">（実質獲得 ${toActualBalls(nominal).toLocaleString()}）</p>
    ${sub}
  </div>`;
}

// 超LIMIT BREAK BONUS：獣王のチャージ画面と同じ並び
//   バナー → 上乗せ抽選中/終了 → 上乗せ回数 → 合計出玉（大きく、上乗せで浮き上がって増える）→ 結果メッセージ → ボタン → 履歴
function superLbHtml(p) {
  const status = p.uwanoseDone
    ? `<p class="uwanose-done">上乗せ終了</p>`
    : `<p class="uwanose-lottery">上乗せ抽選中</p>`;
  const btns = p.uwanoseDone
    ? `<button class="btn-action" onclick="enterLt()">▶ 次へ（ST131回の頭から）</button>`
    : `<button class="btn-action" onclick="handleUwanose()">▶ 上乗せ抽選</button>
       <button class="btn-sub" onclick="handleUwanoseSkip()">最後まで</button>`;
  const message = p.message || '3000個獲得！ ここから50%ループで＋1,500個ずつ上乗せ';
  return `<div class="super-banner">超LIMIT BREAK BONUS</div>
    ${status}
    <div class="charge-meta"><span>上乗せ ${p.uwanose}回</span><span>実質獲得 ${toActualBalls(p.total).toLocaleString()}球</span></div>
    <div class="payout-area">
      <p class="payout-num rainbow">${p.total.toLocaleString()}<span class="payout-unit">個</span></p>
    </div>
    <div class="charge-event">${message}</div>
    <div class="charge-btns">${btns}</div>
    <div class="charge-history">${p.history.map((h) => `<div>${h}</div>`).join('')}</div>`;
}

function buildScreen(state) {
  const p = game.pending;
  switch (state) {

    case 'normal_idle':
      return `<div class="screen">
        <button class="btn-start" onclick="handleStart()">START</button>
        <p class="prob-hint">大当たり確率 1/348（出玉オール1500個・${LT_NAME}突入率 50%）</p>
        <div class="spin-rate-block">
          <span class="spin-rate-label">先ローリング</span>
          <select class="spin-rate-select" onchange="handleFlashChange(this.value)">${flashOptionsHtml()}</select>
        </div>
        <div class="spin-rate-block">
          <span class="spin-rate-label">1000円あたりの回転数</span>
          <select class="spin-rate-select" onchange="handleSpinRateChange(this.value)">${spinRateOptionsHtml()}</select>
        </div>
        ${theoryRateHtml()}
        <div class="auto-spin-btns">
          <div class="auto-spin-wrap">
            <button class="btn-auto" onclick="autoSpin(${Math.round(tenThousandYenSpins())})">1万円分回す</button>
            <p class="spin-cost-hint">約${Math.round(tenThousandYenSpins())}回転分</p>
          </div>
        </div>
        <div style="display:flex; gap:8px;">
          <button class="btn-taiten" onclick="handleTaiten()">退店する</button>
          <button class="btn-taiten" onclick="handleShowRanking()">🏆 ランキング</button>
        </div>
      </div>`;

    case 'ranking_view':
      return `<div class="screen">
        <p class="rush-result-title">🏆 最高出玉ランキング</p>
        <button class="btn-sub" onclick="handleRankingBack()">戻る</button>
        <div class="rush-result-box">
          ${renderRankingList(loadRanking())}
        </div>
      </div>`;

    case 'flash':
      return `<div class="screen">
        <p class="result-sub">${p.interval}回転</p>
        ${sakiHtml()}
        <p class="shinraido">${flashLabel()}</p>
        <button class="btn-action" onclick="handleFlashJudge()">▶ 判定</button>
      </div>`;

    case 'flash_miss':
      return `<div class="screen">
        <p class="result-main lose">はずれ</p>
        <button class="btn-sub" onclick="backToNormal()" style="margin-top:8px;">続ける</button>
      </div>`;

    case 'zugara_hit':
      return `<div class="screen">
        <p class="result-sub">${p.interval}回転で大当たり</p>
        ${bonusBox('図柄揃い！', FIRST_HIT_BALLS)}
        ${hitIntervalProbHtml(p.interval)}
        <p class="prob-hint">${LT_NAME}突入率 50%</p>
        <button class="gasha-button" onclick="handleLtJudge()">PUSH</button>
        ${shareTabHtml('zugara')}
      </div>`;

    case 'judge_win':
      return `<div class="screen">
        <p class="judge-win">${LT_NAME}<br>突入！</p>
        <p class="result-sub">ST${LT_ST}回（前半${LT_FIRST_SPINS}回＋後半${LT_SECOND_SPINS}回＋最終1回転）</p>
        ${shareNote(`${LT_NAME}突入 50%`)}
        <button class="btn-action" onclick="enterLt()">▶ ${LT_NAME}へ</button>
      </div>`;

    case 'judge_lose':
      return `<div class="screen">
        <p class="result-main lose small">${LT_NAME}ならず…</p>
        <p class="result-sub">通常時へ戻ります（時短なし）</p>
        ${shareNote('通常へ 50%')}
        ${noLtStreakNoticeHtml()}
        <button class="btn-sub" onclick="handleSessionEnd()" style="margin-top:8px;">▶ 通常へ戻る</button>
      </div>`;

    case 'lt_idle':
      return ltIdleScreen();

    case 'lt_hit': {
      const b = p.bonus;
      const head = `<p class="result-sub">ST${p.spins}回転目（${PHASE_NAMES[b.phase]}）で当選</p>
        <p class="chain-label">${game.session.hits}連チャン</p>`;
      if (b.kind === 'super_lb') {
        return `<div class="screen">${head}${superLbHtml(p)}${p.uwanoseDone ? '' : shareNote('超LIMIT BREAK BONUS 50%')}</div>`;
      }
      const share = b.kind === 'lb' ? shareNote('LIMIT BREAK BONUS 1500個 50%') : shareNote('後半の当たり 3000個 100%');
      return `<div class="screen">
        ${head}
        ${bonusBox(b.kind === 'lb' ? 'LIMIT BREAK BONUS' : 'とある魔術の最強激突 勝利！', b.balls, b.kind === 'lb' ? 'standard' : 'premium', roundsText(b.balls))}
        ${share}
        <button class="btn-action" onclick="enterLt()">▶ 次へ（ST131回の頭から）</button>
      </div>`;
    }

    case 'lt_restart':
      return `<div class="screen">
        <p class="judge-win restart">ReSTART</p>
        <p class="result-sub">LAST CHANCE 成功！ ST${LT_ST}回 再セット（出玉なし）</p>
        <p class="chain-label">${game.session.hits}連チャン中</p>
        ${shareNote('LAST CHANCE 成功 1/4')}
        <button class="btn-action" onclick="enterLt()">▶ ST131回の頭から</button>
      </div>`;

    case 'last_chance_lose':
      return `<div class="screen">
        <p class="result-main lose small">LAST CHANCE 失敗…</p>
        <button class="btn-action" onclick="endSession()">▶ リザルトへ</button>
      </div>`;

    case 'session_result': {
      const s = game.session;
      const rank = game.lastRankResult;
      return `<div class="screen">
        <p class="result-main lose small">${LT_NAME}終了</p>
        <p class="rush-result-title">リザルト</p>
        <div class="rush-result-box">
          <div class="result-row highlight">
            <span class="rr-label">連チャン数（初当たり含む）</span>
            <span class="rr-val gold">${s.hits}連</span>
          </div>
          <div class="result-row">
            <span class="rr-label">TOTAL</span>
            <span class="rr-val gold">${s.nominalBalls.toLocaleString()}個</span>
          </div>
          <div class="result-row">
            <span class="rr-label">獲得出玉</span>
            <span class="rr-val">${Math.round(s.actualBalls).toLocaleString()}球</span>
          </div>
        </div>
        <button class="btn-action" onclick="handleSessionEnd()">▶ 通常へ戻る</button>
        <div class="rush-result-box">
          <p class="rr-section">🏆 最高出玉ランキング</p>
          ${rank && rank.madeList ? '<p class="rank-madelist">ランクイン！</p>' : ''}
          ${renderRankingList(rank ? rank.list : loadRanking(), rank ? rank.entry : null)}
        </div>
      </div>`;
    }

    case 'eigyo_alert':
      return `<div class="screen">
        <p style="font-size:22px; font-weight:bold; color:var(--c-ruri); text-align:center; line-height:1.6;">
          営業時間終了になりました
        </p>
        <p style="font-size:16px; color:#666; text-align:center;">このまま居座り続けますか？</p>
        <div style="display:flex; gap:16px; margin-top:8px;">
          <button class="btn-action" style="flex:1;" onclick="handleEigyoHai()">はい</button>
          <button class="btn-action" style="flex:1; background:linear-gradient(135deg,#999,#666); border-color:#ccc;"
            onclick="handleEigyoIie()">いいえ</button>
        </div>
      </div>`;

    case 'taiten_result': {
      const mochi = Math.floor(game.mochiDama);
      const mochiYen = Math.round(mochi * YEN_PER_BALL);
      const shuushi = mochiYen - game.toushi;
      const shuushiColor = shuushi >= 0 ? '#2e9e5b' : '#d24141';
      const shuushiSign = shuushi >= 0 ? '＋' : '';
      return `<div class="screen">
        <p style="font-size:24px; font-weight:bold; color:#666;">退店します</p>
        <div class="rush-result-box" style="max-width:320px;">
          <p class="rr-section" style="margin-bottom:8px;">収支発表</p>
          <div class="result-row">
            <span class="rr-label">総回転数</span>
            <span class="rr-val">${game.totalSpins.toLocaleString()}回</span>
          </div>
          <div class="result-row">
            <span class="rr-label">投資金額</span>
            <span class="rr-val" style="color:#d24141;">${game.toushi.toLocaleString()}円</span>
          </div>
          <div class="result-row">
            <span class="rr-label">持ち球換算</span>
            <span class="rr-val">${mochiYen.toLocaleString()}円</span>
          </div>
          <hr class="result-hr">
          <div class="result-row highlight">
            <span class="rr-label" style="font-weight:bold;">収支</span>
            <span class="rr-val" style="color:${shuushiColor}; font-size:22px;">
              ${shuushiSign}${shuushi.toLocaleString()}円
            </span>
          </div>
          <hr class="result-hr">
          <div class="result-row">
            <span class="rr-label">初当たり</span>
            <span class="rr-val">${game.normalHitCount}回</span>
          </div>
          <div class="result-row">
            <span class="rr-label">${LT_NAME}突入</span>
            <span class="rr-val">${game.ltEntryCount}回</span>
          </div>
        </div>
        <button class="btn-action" onclick="resetGame()" style="margin-top:8px;">▶ 最初の画面に戻る</button>
      </div>`;
    }

    default:
      return `<div class="screen"><p>...</p></div>`;
  }
}

function renderLtStats() {
  const s = game.ltStats;
  const prob = (hits, spins) => hits > 0 && spins > 0 ? '1/' + (spins / hits).toFixed(1) : '1/―';
  const set = (id, v) => { document.getElementById(id).textContent = v; };
  set('rs-first-hits', s.firstHits + '回');
  set('rs-first-prob', prob(s.firstHits, s.firstSpins));
  set('rs-first-spins', s.firstSpins + '回');
  set('rs-super', s.superLb + '回');
  set('rs-uwanose', s.uwanose + '回');
  set('rs-second-hits', s.secondHits + '回');
  set('rs-second-prob', prob(s.secondHits, s.secondSpins));
  set('rs-second-spins', s.secondSpins + '回');
  set('rs-restarts', s.restarts + '回');
  set('rs-last-tries', s.lastTries + '回');
}

function renderLog() {
  const el = document.getElementById('log-list');
  el.innerHTML = game.log.map(item =>
    `<div class="log-item ${item.type}">${item.text}</div>`
  ).join('');
}

render();

// ---- 高速消化：1回ずつ自動で高速消化（STの最初から残り10回までがちょうど3秒の速さ）----
// 残り回数は1回ずつ減っていく見た目。途中で当たれば当たり画面へ
const FAST_SKIP_STOP_AT = 10;
const FAST_SKIP_FULL_MS = 3000;
let fastSkipping = false;
// o = { remaining: () => 残り回数, stMax: ST回数, spin: () => 画面が変わったら true, toIdle: () => void,
//       stopAt: 止める残り回数（null なら止めない。既定 10）, spinMs: 1回あたりのミリ秒（省略時は stMax から計算） }
function runFastSkip(o) {
  if (isCompleteBlockingPlay()) return;
  const stopAt = o.stopAt === undefined ? FAST_SKIP_STOP_AT : o.stopAt;
  if (fastSkipping || (stopAt !== null && o.remaining() <= stopAt)) return;
  fastSkipping = true;
  const spinMs = o.spinMs || FAST_SKIP_FULL_MS / (o.stMax - (stopAt || 0));
  const screen = document.querySelector('#main-screen .screen');
  if (screen) screen.classList.add('fast-skipping');
  document.querySelectorAll('#main-screen button').forEach((b) => { b.disabled = true; });
  const numEl = document.getElementById('st-remaining-num');
  const start = performance.now();
  let done = 0;
  const tick = (now) => {
    if (isCompleteBlockingPlay()) {
      fastSkipping = false;
      render();
      return;
    }
    const due = Math.floor((now - start) / spinMs) + 1;
    while (done < due) {
      done++;
      if (o.spin() || isCompleteBlockingPlay()) { fastSkipping = false; return; }
      if (numEl) numEl.textContent = o.remaining();
      if (stopAt !== null && o.remaining() <= stopAt) { fastSkipping = false; o.toIdle(); return; }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

Complete.setup({
  getDiff: () => game.mochiDama - game.toushi / YEN_PER_BALL,
  onResult: handleTaiten,
  onRestart: resetGame,
  adjust: n => {
    const last = game.slump.at(-1);
    // 再描画の直前に記録した調整前の差玉を取り除く。
    if (last?.x === game.totalSpins && last.y === currentDiffBalls()) game.slump.pop();
    game.mochiDama -= n;
    if (game.session) game.session.actualBalls -= n;
    render();
  },
});
