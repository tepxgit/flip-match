'use strict';

/* =========================================================
   Flip Match — memory match prize game
   Rules:
   - Minor prize: flip 2 cards of the same amount → win.
   - Jackpot: flip 2 cards of the same jackpot → get a 3rd flip;
     3rd card also that jackpot → win.
   - ASIM (optional): flip any 2 ASIM cards → win (eating the sour item
     happens in person, the app doesn't track it).
   - Bokya: decoy cards. They never win; a Bokya pair is just a miss.
   - Anything else → miss, cards flip back, next player.
   - Won cards stay face-up and out of play.
   ========================================================= */

const APP_VERSION = 'v28';   // keep in sync with VERSION in sw.js
const STORE_KEY = 'flipmatch.v1';
const MISS_DELAY = 2000;      // ms cards stay visible after a miss
const HANDOFF_DELAY = 2500;   // ms the board stays locked when a new player's turn starts
const HISTORY_MAX = 30;
const MAX_ROUNDS = 20;

const $ = (sel) => document.querySelector(sel);
const fmt = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------- state ---------------- */

const defaultConfig = () => ({
  prizes: [{ amount: 20, pairs: 4 }, { amount: 50, pairs: 2 }, { amount: 100, pairs: 1 }],
  jackpots: [{ amount: 1000, count: 1 }],
  asim: { on: false, amount: 100, pairs: 1 },   // sour challenge cards
  bokya: 4,
  askNames: true,            // false: winners claim on the spot, recorded as "Player #N" and already paid
  pin: '',
  numbers: 'off',            // card backs: 'off' | 'order' (1, 2, 3…) | 'random' (scattered)
  fullscreenOnStart: true,
  turnLimit: 0,
  showClock: true,
  bokyaStay: false,
  matchMode: 'pair',
  lockLandscape: false,      // 'pair': every pair has its own picture | 'amount': all cards of an amount share one picture
});

let state = load() || {
  phase: 'setup',          // setup | playing | over
  config: defaultConfig(),
  cards: [],               // {type, amount, won}
  player: 1,
  turn: { flipped: [], outcome: null },   // outcome: null | {kind, ...}
  winners: [],             // {id, name, type, amount, time, paid}
  history: [],
};
// state.plan: one board setup per round. state.planIdx: the round being played.
// state.config: the shared settings plus the setup of the current round.
const BOARD_KEYS = ['prizes', 'jackpots', 'asim', 'bokya', 'bokyaStay', 'matchMode', 'numbers', 'showClock', 'turnLimit'];
if (!state.config) state.config = defaultConfig();
// Saved before scattered numbers existed: showNumbers was a yes/no.
[state.config, ...(state.plan || [])].forEach((c) => {
  if (!c.numbers) c.numbers = c.showNumbers ? 'order' : 'off';
  delete c.showNumbers;
});
if (!state.plan?.length) {   // saved before rounds existed: its setup becomes round 1
  state.plan = [Object.fromEntries(BOARD_KEYS.filter((k) => k in state.config).map((k) => [k, state.config[k]]))];
  state.planIdx = 0;
}
let editIdx = state.planIdx || 0;   // round shown on the setup screen
if (editIdx >= state.plan.length) editIdx = 0;

let busy = false;          // blocks taps during animations / delays
let missTimer = null;
let handoffUntil = 0, handoffTimer = null;   // short pause between players so a stray tap can't flip a card

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* storage full/blocked */ }
}

/* ---------------- helpers ---------------- */

// Match key depends on the picture mode, so what you see is always what matches:
//  'pair'   — every pair / jackpot set has its own picture and only matches itself.
//  'amount' — cards of the same kind and amount share a picture and all match each other.
// Games saved before the option existed used 'amount'.
const amountMode = () => (state.config?.matchMode || 'amount') === 'amount';
const keyOf = (c) => (c.type === 'bokya' || c.type === 'asim' ? c.type   // any ASIM matches any other ASIM
  : amountMode() || c.set == null ? `${c.type}:${c.amount}` : `set:${c.set}`);
const groupOf = (c) => `${c.type}:${c.amount}`;   // for the "left" chips
const PRIZE_ICONS = ['🎅', '⛄', '🦌', '🔔', '🧦', '🍪', '🎀', '🕯️', '🧸', '🍭', '🎄', '🛷', '🧤', '🥛', '🎶', '🍬', '🎺', '🤶', '🧣', '🥧', '🍫', '🎻', '🪅', '🏠'];
const JACKPOT_ICONS = ['⭐', '👑', '💎', '🏆', '💰', '🎖️', '🔮', '🎊'];
const ASIM_ICON = '😖';
const isPrizeLike = (c) => c.type === 'prize' || c.type === 'jackpot' || c.type === 'asim';
const asimPairs = (cfg) => (cfg?.asim?.on ? cfg.asim.pairs : 0);   // games saved before ASIM have no cfg.asim
const typeName = (t) => ({ jackpot: '★ Jackpot', asim: `${ASIM_ICON} ASIM` }[t] || 'Prize');

function secureRandomInt(max) {
  // unbiased integer in [0, max)
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / max) * max;
  let x;
  do { crypto.getRandomValues(buf); x = buf[0]; } while (x >= limit);
  return x % max;
}
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = secureRandomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildDeck(cfg) {
  const deck = [];
  let set = 0;
  // 'pair' mode: every pair / jackpot set gets its own picture. 'amount' mode: one picture per amount.
  // If we run out of pictures, add a number (🎅2).
  const perAmount = cfg.matchMode === 'amount';
  const iconPicker = (list) => {
    const pool = shuffle([...list]); let n = 0;
    return () => { const ic = pool[n % pool.length]; const round = Math.floor(n / pool.length); n++; return round ? ic + (round + 1) : ic; };
  };
  const prizeIcon = iconPicker(PRIZE_ICONS), jpIcon = iconPicker(JACKPOT_ICONS);
  cfg.prizes.forEach((p) => {
    let icon = prizeIcon();
    for (let k = 0; k < p.pairs; k++) {
      if (k && !perAmount) icon = prizeIcon();
      set++;
      for (let i = 0; i < 2; i++) deck.push({ type: 'prize', amount: p.amount, set, icon, won: false });
    }
  });
  cfg.jackpots.forEach((j) => {
    let icon = jpIcon();
    for (let k = 0; k < j.count; k++) {
      if (k && !perAmount) icon = jpIcon();
      set++;
      for (let i = 0; i < 3; i++) deck.push({ type: 'jackpot', amount: j.amount, set, icon, won: false });
    }
  });
  for (let i = 0; i < asimPairs(cfg) * 2; i++) deck.push({ type: 'asim', amount: cfg.asim.amount, icon: ASIM_ICON, won: false });
  for (let i = 0; i < cfg.bokya; i++) deck.push({ type: 'bokya', amount: 0, won: false });
  shuffle(deck);
  // Numbers are fixed for the whole round, so remembering them still helps.
  const nums = deck.map((_, i) => i + 1);
  if (cfg.numbers === 'random') shuffle(nums);
  deck.forEach((c, i) => { c.num = nums[i]; });
  return deck;
}
const cardNo = (c, i) => c.num || i + 1;   // boards saved before c.num existed are in order

function snapshot() {
  return JSON.parse(JSON.stringify({ cards: state.cards, player: state.player, winners: state.winners, phase: state.phase }));
}
function pushHistory() {
  state.history.push(snapshot());
  if (state.history.length > HISTORY_MAX) state.history.shift();
}

function show(id) {
  ['setup', 'game', 'winners'].forEach((s) => { $('#' + s).hidden = s !== id; });
  if (id === 'game') { layoutBoard(); requestWakeLock(); }
  document.documentElement.classList.toggle('in-game', id === 'game');
  document.documentElement.classList.toggle('want-landscape', id === 'game' && !!state.config?.lockLandscape);
  if (id === 'game') orientationLock(); else orientationUnlock();
  if (typeof sfx !== 'undefined') sfx.setMusicWanted(id === 'game');
}

/* ---------------- setup screen ---------------- */

function cfgRow(kind, a, b) {
  const row = document.createElement('div');
  row.className = 'cfg-row';
  row.dataset.kind = kind;
  row.innerHTML = `
    <input type="number" class="a" min="0" step="any" inputmode="decimal" placeholder="Amount" value="${a || ''}">
    <input type="number" class="b" min="1" step="1" inputmode="numeric" placeholder="${kind === 'prize' ? 'Pairs' : 'Count'}" value="${b || ''}">
    <button type="button" class="btn ghost rm" aria-label="Remove">✕</button>
    <div class="row-sub"></div>`;
  row.querySelector('.rm').addEventListener('click', () => { row.remove(); renderEmptyNotes(); updateSummary(); });
  return row;
}

function renderEmptyNotes() {
  [['#prize-rows', 'No minor prizes.'], ['#jackpot-rows', 'No jackpots.']].forEach(([sel, msg]) => {
    const box = $(sel);
    const note = box.querySelector('.empty-note');
    const hasRows = box.querySelector('.cfg-row');
    if (!hasRows && !note) box.insertAdjacentHTML('beforeend', `<p class="empty-note">${msg}</p>`);
    if (hasRows && note) note.remove();
  });
}

function renderSetup() {
  const cfg = { ...state.config, ...state.plan[editIdx] };
  renderRoundTabs();
  const pr = $('#prize-rows'), jr = $('#jackpot-rows');
  pr.innerHTML = ''; jr.innerHTML = '';
  cfg.prizes.forEach((p) => pr.appendChild(cfgRow('prize', p.amount, p.pairs)));
  cfg.jackpots.forEach((j) => jr.appendChild(cfgRow('jackpot', j.amount, j.count)));
  const asim = cfg.asim || defaultConfig().asim;
  $('#asim-on').checked = !!asim.on;
  $('#asim-amount').value = asim.amount || '';
  $('#asim-pairs').value = asim.pairs || '';
  $('#bokya').value = cfg.bokya;
  $('#pin').value = cfg.pin || '';
  $('#ask-names').checked = cfg.askNames !== false;
  $('#number-mode').value = cfg.numbers;
  $('#fs-on-start').checked = cfg.fullscreenOnStart !== false;
  $('#turn-limit').value = String(cfg.turnLimit || 0);
  $('#show-clock').checked = cfg.showClock !== false;
  $('#bokya-stay').checked = !!cfg.bokyaStay;
  $('#match-mode').value = cfg.matchMode || 'pair';
  $('#lock-landscape').checked = !!cfg.lockLandscape;
  renderEmptyNotes();
  updateSummary();
}

// The round being edited, exactly as typed (may be incomplete).
function readBoard() {
  const read = (kind) => [...document.querySelectorAll(`.cfg-row[data-kind="${kind}"]`)]
    .map((r) => [r.querySelector('.a').value.trim(), r.querySelector('.b').value.trim()])
    .filter(([a, b]) => a !== '' || b !== '')
    .map(([a, b]) => [Number(a), Number(b)]);
  return {
    prizes: read('prize').map(([amount, pairs]) => ({ amount, pairs })),
    jackpots: read('jackpot').map(([amount, count]) => ({ amount, count })),
    asim: { on: $('#asim-on').checked, amount: Number($('#asim-amount').value), pairs: Number($('#asim-pairs').value) },
    bokya: Number($('#bokya').value),
    bokyaStay: $('#bokya-stay').checked,
    matchMode: $('#match-mode').value === 'amount' ? 'amount' : 'pair',
    numbers: $('#number-mode').value,
    showClock: $('#show-clock').checked,
    turnLimit: Number($('#turn-limit').value) || 0,
  };
}

// Settings that apply to every round.
function readShared() {
  return {
    askNames: $('#ask-names').checked,
    pin: $('#pin').value.trim(),
    fullscreenOnStart: $('#fs-on-start').checked,
    lockLandscape: $('#lock-landscape').checked,
  };
}

// First problem with a round's setup, or ''.
function boardError({ prizes, jackpots, asim, bokya }) {
  const whole = (n, min) => Number.isInteger(n) && n >= min;
  const dupe = (list) => new Set(list.map((x) => x.amount)).size !== list.length;
  if (prizes.some((p) => !(p.amount > 0))) return 'Every minor prize needs an amount above 0.';
  if (prizes.some((p) => !whole(p.pairs, 1))) return 'Pairs must be a whole number of 1 or more.';
  if (jackpots.some((j) => !(j.amount > 0))) return 'Every jackpot needs an amount above 0.';
  if (jackpots.some((j) => !whole(j.count, 1))) return 'Jackpot count must be a whole number of 1 or more.';
  if (asim?.on && !(asim.amount > 0)) return 'ASIM needs an amount above 0.';
  if (asim?.on && !whole(asim.pairs, 1)) return 'ASIM pairs must be a whole number of 1 or more.';
  if (!whole(bokya, 0)) return 'Bokya must be a whole number (0 or more).';
  if (dupe(prizes)) return 'Two minor-prize rows have the same amount — combine them into one row.';
  if (dupe(jackpots)) return 'Two jackpot rows have the same amount — combine them into one row.';
  if (!prizes.length && !jackpots.length && !asim?.on) return 'Add at least one minor prize, jackpot or ASIM pair.';
  return '';
}

function boardTotals(b) {
  const sum = (list, f) => list.reduce((s, x) => s + Math.max(0, f(x) || 0), 0);
  const asimP = Math.max(0, asimPairs(b) || 0);
  const t = {
    prizeCards: sum(b.prizes, (p) => p.pairs * 2), jpCards: sum(b.jackpots, (j) => j.count * 3),
    asimCards: asimP * 2, bokya: Math.max(0, b.bokya || 0),
    minor: sum(b.prizes, (p) => p.amount * p.pairs), jackpot: sum(b.jackpots, (j) => j.amount * j.count),
    asim: asimP * (b.asim?.amount || 0),
  };
  t.cards = t.prizeCards + t.jpCards + t.asimCards + t.bokya;
  t.payout = t.minor + t.jackpot + t.asim;
  return t;
}

/* ---- rounds: each has its own board setup ---- */

function renderRoundTabs() {
  const n = state.plan.length;
  $('#round-tabs').innerHTML = state.plan.map((_, i) =>
    `<button type="button" class="btn small round-tab ${i === editIdx ? 'on' : ''}" data-round="${i}" aria-pressed="${i === editIdx}">Round ${i + 1}</button>`).join('');
  $('#add-round').disabled = n >= MAX_ROUNDS;
  $('#remove-round').hidden = n < 2;
  $('#remove-round').textContent = `Remove round ${editIdx + 1}`;
  $('#board-head').hidden = $('#shared-head').hidden = n < 2;
  $('#board-head').textContent = `Round ${editIdx + 1} setup`;
  $('#start').textContent = n > 1 ? 'Shuffle & start round 1' : 'Shuffle & start';
  $('#start-here').hidden = editIdx === 0;
  $('#start-here').textContent = `Start from round ${editIdx + 1} instead`;
}
function selectRound(i) {
  editIdx = i;
  $('#setup-error').textContent = '';
  renderSetup();
}
function addRound() {
  if (state.plan.length >= MAX_ROUNDS) return;
  state.plan.push(JSON.parse(JSON.stringify(state.plan[editIdx])));   // start from a copy of the round on screen
  selectRound(state.plan.length - 1);
}
function removeRound() {
  modal(`
    <h2>Remove round ${editIdx + 1}?</h2>
    <p>Its setup will be deleted. The other rounds stay as they are.</p>
    <button class="btn danger" data-act="yes">Remove round</button>
    <button class="btn ghost" data-act="no">Cancel</button>`, '', {
    yes: () => { closeModal(); state.plan.splice(editIdx, 1); selectRound(Math.min(editIdx, state.plan.length - 1)); },
    no: closeModal,
  });
}

function updateSummary() {
  const board = readBoard();
  if (state.phase === 'setup') {   // keep edits as they are typed, so switching rounds or refreshing loses nothing
    state.plan[editIdx] = board;
    Object.assign(state.config, readShared());
    save();
  }
  const t = boardTotals(board);
  $('#asim-fields').hidden = !board.asim.on;
  $('#asim-total').textContent = fmt(t.asim);

  // per-row subtotal: amount × count
  document.querySelectorAll('.cfg-row').forEach((row) => {
    const a = Number(row.querySelector('.a').value), b = Number(row.querySelector('.b').value);
    const unit = row.dataset.kind === 'prize' ? 'pair' : 'jackpot';
    row.querySelector('.row-sub').textContent =
      a > 0 && b > 0 ? `${fmt(a)} × ${b} ${unit}${b === 1 ? '' : 's'} = ${fmt(a * b)}` : '';
  });
  $('#minor-total').textContent = fmt(t.minor);
  $('#jackpot-total').textContent = fmt(t.jackpot);

  const multi = state.plan.length > 1;
  const all = state.plan.map(boardTotals);
  $('#summary').innerHTML = `
    <div class="pay-grid">
      <div class="pay"><div class="l">Minor prizes</div><div class="v">${fmt(t.minor)}</div></div>
      <div class="pay jp"><div class="l">Jackpots</div><div class="v">${fmt(t.jackpot)}</div></div>
      ${board.asim.on ? `<div class="pay asim"><div class="l">ASIM ${ASIM_ICON}</div><div class="v">${fmt(t.asim)}</div></div>` : ''}
      <div class="pay grand"><div class="l">${multi ? `Round ${editIdx + 1} prize amount` : 'Total prize amount'}</div><div class="v">${fmt(t.payout)}</div></div>
    </div>
    <div class="cards-line">Total cards: <b>${t.cards}</b> &nbsp;·&nbsp; prize ${t.prizeCards} · jackpot ${t.jpCards}${board.asim.on ? ` · ASIM ${t.asimCards}` : ''} · bokya ${t.bokya}</div>
    ${multi ? `<div class="all-rounds">All ${all.length} rounds: <b>${fmt(all.reduce((s, x) => s + x.payout, 0))}</b> in prizes<br>${all.map((x, i) => `Round ${i + 1}: ${fmt(x.payout)}, ${x.cards} cards`).join(' · ')}</div>` : ''}`;
}

function startGame(from) {
  updateSummary();   // store what's on screen
  const bad = state.plan.findIndex((b) => boardError(b));
  if (bad >= 0) {
    const multi = state.plan.length > 1;
    if (bad !== editIdx) selectRound(bad);
    $('#setup-error').textContent = (multi ? `Round ${bad + 1}: ` : '') + boardError(state.plan[bad]);
    return;
  }
  if (state.config.pin && !/^\d{1,8}$/.test(state.config.pin)) { $('#setup-error').textContent = 'PIN must be numbers only.'; return; }
  $('#setup-error').textContent = '';

  const unpaid = state.winners.filter((w) => !w.paid).length;
  if (unpaid) {
    modal(`
      <h2>Keep winners list?</h2>
      <p>${unpaid} winner(s) are still unpaid. New winners will be added to the same list.</p>
      <button class="btn primary" data-act="ok">Start new board</button>
      <button class="btn ghost" data-act="cancel">Cancel</button>`, '', {
      ok: () => { closeModal(); startRound(from); },
      cancel: closeModal,
    });
  } else startRound(from);
}

function startRound(idx) {
  sfx.tensionStop();
  clearTimeout(missTimer); busy = false; endHandoff();
  state.planIdx = idx;
  state.config = { ...state.config, ...JSON.parse(JSON.stringify(state.plan[idx])) };
  if (state.config.fullscreenOnStart) fullscreen.enter();   // still inside the tap, so the browser allows it
  state.cards = buildDeck(state.config);
  state.player = 1;
  state.turn = { flipped: [], outcome: null };
  state.history = [];
  state.phase = 'playing';
  state.clock = { start: null, paused: 0, pausedAt: null, end: null };
  resetTurnTimer();
  save();
  renderBoard(true);
  defaultStatus();
  show('game');
}

const hasNextRound = () => state.planIdx + 1 < state.plan.length;
const roundNo = () => (state.plan.length > 1 ? state.planIdx + 1 : null);   // null for a single-round game

/* ---------------- board ---------------- */

function cardHTML(c, i) {
  let front;
  if (c.type === 'bokya') front = `<div class="face front bokya"><div class="ico">🪨</div><div class="kind">Bokya</div></div>`;
  else if (c.type === 'jackpot') front = `<div class="face front jackpot"><div class="ico">${c.icon || '⭐'}</div><div class="kind">Jackpot</div><div class="amt">${fmt(c.amount)}</div></div>`;
  else if (c.type === 'asim') front = `<div class="face front asim"><div class="ico">${ASIM_ICON}</div><div class="kind">ASIM</div><div class="amt">${fmt(c.amount)}</div></div>`;
  else front = `<div class="face front prize"><div class="ico">${c.icon || '🎁'}</div><div class="kind">Prize</div><div class="amt">${fmt(c.amount)}</div></div>`;
  return `<button type="button" class="card" data-i="${i}" aria-label="Card ${cardNo(c, i)}">
    <div class="card-inner">
      <div class="face back"><span class="num" aria-hidden="true">${state.config.numbers !== 'off' ? cardNo(c, i) : '❄'}</span></div>
      ${front}
    </div></button>`;
}

function renderBoard(rebuild) {
  const board = $('#board');
  if (rebuild || board.children.length !== state.cards.length) {
    board.innerHTML = state.cards.map(cardHTML).join('');
    layoutBoard();
  }
  const flipped = new Set(state.turn.flipped);
  [...board.children].forEach((el, i) => {
    const c = state.cards[i];
    const up = c.won || c.revealed || flipped.has(i);
    el.classList.toggle('up', up);
    el.classList.toggle('won', c.won);
    el.classList.toggle('revealed', !!c.revealed);
    el.classList.toggle('picked', flipped.has(i));
    el.classList.toggle('locked', up);
    el.setAttribute('aria-label', up ? `Card ${cardNo(c, i)}: ${c.type === 'bokya' ? 'Bokya' : (c.type === 'asim' ? 'ASIM' : c.type) + ' ' + c.amount}` : `Card ${cardNo(c, i)}, face down`);
  });
  $('#player-num').textContent = '#' + state.player;
  renderRemaining();
}

function renderRemaining() {
  const groups = new Map();
  state.cards.forEach((c) => {
    if (!isPrizeLike(c)) return;
    const k = groupOf(c);
    if (!groups.has(k)) groups.set(k, { type: c.type, amount: c.amount, total: 0, left: 0 });
    const g = groups.get(k);
    g.total++; if (!c.won) g.left++;
  });
  const per = (t) => (t === 'jackpot' ? 3 : 2);
  const rank = { jackpot: 0, prize: 1, asim: 2 };
  const chips = [...groups.values()]
    .sort((a, b) => rank[a.type] - rank[b.type] || b.amount - a.amount)
    .map((g) => {
      const leftSets = g.left / per(g.type), totalSets = g.total / per(g.type);
      const label = g.type === 'jackpot' ? `★ ${fmt(g.amount)}` : g.type === 'asim' ? `${ASIM_ICON} ${fmt(g.amount)}` : fmt(g.amount);
      return `<span class="chip ${g.type === 'jackpot' ? 'jp' : g.type === 'asim' ? 'asim' : ''} ${leftSets === 0 ? 'done' : ''}">${label} · ${leftSets}/${totalSets} left</span>`;
    });
  if (roundNo()) chips.unshift(`<span class="chip round">Round ${roundNo()} of ${state.plan.length}</span>`);
  $('#remaining').innerHTML = chips.join('');
}

function layoutBoard() {
  const wrap = $('#board-wrap');
  const n = state.cards.length;
  if (!n || wrap.offsetParent === null) return;
  const cs = getComputedStyle(wrap);
  const W = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const H = wrap.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const gap = Math.max(4, Math.min(10, Math.round(Math.min(W, H) / 70)));
  let best = { w: 0, cols: 1 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const w = Math.min((W - gap * (cols - 1)) / cols, ((H - gap * (rows - 1)) / rows) * 0.75);
    if (w > best.w) best = { w, cols };
  }
  const root = document.documentElement.style;
  root.setProperty('--card-w', Math.max(28, Math.floor(best.w)) + 'px');
  root.setProperty('--gap', gap + 'px');
  $('#board').style.setProperty('--cols', best.cols);
}

function setStatus(text, cls = '') {
  const s = $('#status');
  s.textContent = text;
  s.className = 'status ' + cls;
}

function defaultStatus() {
  const f = state.turn.flipped.length;
  if (f === 0) setStatus('Tap 2 cards');
  else if (f === 1) setStatus('Tap 1 more card');
}

/* ---------------- turn logic ---------------- */

function onCardTap(i) {
  if (busy || state.phase !== 'playing' || state.turn.outcome || Date.now() < handoffUntil || rotateHintShowing()) return;
  const c = state.cards[i];
  if (!c || c.won || c.revealed || state.turn.flipped.includes(i)) return;

  state.turn.flipped.push(i);
  if (!state.clock) state.clock = { start: null, paused: 0, pausedAt: null, end: null };
  if (!state.clock.start) state.clock.start = Date.now();   // game clock starts at the first flip
  if (state.turn.flipped.length === 3) sfx.tensionStop();
  sfx.flip();
  if (navigator.vibrate) navigator.vibrate(15);
  save();
  renderBoard();
  evaluate();
}

function evaluate() {
  const f = state.turn.flipped.map((i) => state.cards[i]);
  if (f.length < 2) { defaultStatus(); return; }

  const [a, b] = f;
  if (f.length === 2) {
    if (a.type === 'bokya' && b.type === 'bokya') return resolve({ kind: 'miss', bokya: true });
    if (keyOf(a) === keyOf(b)) {
      if (a.type === 'prize') return resolve({ kind: 'win', type: 'prize', amount: a.amount, icon: a.icon });
      if (a.type === 'asim') return resolve({ kind: 'win', type: 'asim', amount: a.amount, icon: ASIM_ICON });
      if (a.type === 'jackpot') {
        setStatus('⭐ Jackpot chance! Flip ONE more card', 'hot');
        sfx.tensionStart();
        state.turn.flipped.forEach((i) => $('#board').children[i].classList.add('flash'));
        return;
      }
    }
    return resolve({ kind: 'miss' });
  }
  // 3rd flip — only reachable after a jackpot pair
  if (keyOf(f[2]) === keyOf(a)) return resolve({ kind: 'win', type: 'jackpot', amount: a.amount, icon: a.icon });
  return resolve({ kind: 'miss', nearJackpot: true });
}

function resolve(outcome) {
  state.turn.outcome = outcome;
  save();
  busy = true;
  // let the flip animation land before reacting
  setTimeout(() => {
    busy = false;
    if (outcome.kind === 'win') ({ jackpot: sfx.jackpot, asim: sfx.asim }[outcome.type] || sfx.win)();
    else if (outcome.timeout) sfx.buzzer();
    else if (outcome.bokya) sfx.bokya();
    else if (outcome.nearJackpot) sfx.sadTrombone();
    else sfx.miss();
    presentOutcome();
  }, 550);
}

function presentOutcome() {
  const o = state.turn.outcome;
  if (!o) return;
  document.querySelectorAll('.card.flash').forEach((el) => el.classList.remove('flash'));

  if (o.kind === 'miss') {
    setStatus(o.timeout ? "⏰ Time's up — next player"
      : o.bokya ? '🪨 Bokya pair! No prize — next player'
      : o.nearJackpot ? 'So close! No jackpot — next player' : 'No match — next player', 'bad');
    busy = true;
    clearTimeout(missTimer);
    missTimer = setTimeout(() => { busy = false; endTurn(); }, MISS_DELAY);
    return;
  }

  if (o.kind === 'win') {
    const jp = o.type === 'jackpot';
    const askNames = state.config?.askNames !== false;
    setStatus(jp ? '⭐ JACKPOT! ⭐' : '🎁 Match!', 'good');
    if (navigator.vibrate) navigator.vibrate(jp ? [100, 50, 100, 50, 300] : [60, 40, 120]);
    modal(`
      <div class="emoji">${o.icon || (jp ? '🌟' : '🎁')}</div>
      <h2>${jp ? 'JACKPOT!' : o.type === 'asim' ? 'ASIM match!' : 'Merry Christmas!'}</h2>
      <div class="big-amt">${fmt(o.amount)}</div>
      ${askNames ? `<p>Enter your name so you can collect your prize.</p>
      <input type="text" id="winner-name" maxlength="40" autocomplete="off" autocapitalize="words" placeholder="Your name">
      <div class="err" id="name-err"></div>` : `<p>Player #${state.player}, claim your prize now!</p>`}
      <button class="btn ${jp ? 'gold' : 'primary'}" data-act="save">${askNames ? 'Save my name' : 'Prize claimed — next player'}</button>`, jp ? 'jackpot' : 'win', {
      save: () => {
        if (!askNames) { closeModal(); recordWin(`Player #${state.player}`, o, true); return; }
        const name = $('#winner-name').value.trim();
        if (!name) { $('#name-err').textContent = 'Please type your name.'; $('#winner-name').focus(); return; }
        closeModal();   // before recordWin, which may open the game-over message
        recordWin(name, o);
      },
    });
    if (!askNames) return;
    const input = $('#winner-name');
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('[data-act="save"]').click(); });
    setTimeout(() => input.focus(), 350);
  }
}

function recordWin(name, o, paid = false) {
  pushHistory();
  state.turn.flipped.forEach((i) => { state.cards[i].won = true; });
  state.winners.push({
    id: Date.now().toString(36) + secureRandomInt(1e6).toString(36),
    name, type: o.type, amount: o.amount, time: new Date().toISOString(), paid, round: roundNo(),
  });
  nextPlayer();
}

function endTurn() {
  pushHistory();
  // Option: any Bokya picked this turn stays face-up for the rest of the game.
  if (state.config?.bokyaStay) {
    state.turn.flipped.forEach((i) => { if (state.cards[i].type === 'bokya') state.cards[i].revealed = true; });
  }
  nextPlayer();
}

function nextPlayer() {
  state.player++;
  state.turn = { flipped: [], outcome: null };
  resetTurnTimer();
  const prizesLeft = state.cards.some((c) => isPrizeLike(c) && !c.won);
  if (!prizesLeft) { state.phase = 'over'; finishRound(true); }
  save();
  renderBoard();
  defaultStatus();
  if (state.phase === 'over') { setTimeout(() => sfx.gameOver(), 300); showGameOver(); }
  else startHandoff();
}

// Lock the board briefly when a new player's turn starts.
function startHandoff() {
  handoffUntil = Date.now() + HANDOFF_DELAY;
  $('#board').classList.add('handoff');
  setStatus(`Player #${state.player} — get ready…`);
  clearTimeout(handoffTimer);
  handoffTimer = setTimeout(endHandoff, HANDOFF_DELAY);
}
function endHandoff() {
  clearTimeout(handoffTimer);
  handoffUntil = 0;
  $('#board').classList.remove('handoff');
  if (state.phase === 'playing' && !state.turn.outcome) defaultStatus();
}

function showGameOver() {
  setStatus('All prizes won!', 'good');
  if (hasNextRound()) {
    const next = state.planIdx + 1, t = boardTotals(state.plan[next]);
    modal(`
      <div class="emoji">🎉</div>
      <h2>Round ${next} complete!</h2>
      ${roundSummaryHTML(state.rounds?.[state.rounds.length - 1])}
      <p>Next: round ${next + 1} of ${state.plan.length} — ${t.cards} cards, ${fmt(t.payout)} in prizes.</p>
      <button class="btn primary" data-act="next">Start round ${next + 1}</button>
      <button class="btn ghost" data-act="host">Host menu</button>`, '', {
      next: () => { closeModal(); requirePin(() => startRound(next)); },
      host: () => { closeModal(); openHostMenu(); },
    });
    return;
  }
  modal(`
    <div class="emoji">🎅</div>
    <h2>${roundNo() ? 'All rounds complete!' : 'All prizes won!'}</h2>
    ${roundSummaryHTML(state.rounds?.[state.rounds.length - 1])}
    <p>The board is cleared. Open the host menu to see the winners list or start a new board.</p>
    <button class="btn primary" data-act="host">Host menu</button>`, '', {
    host: () => { closeModal(); openHostMenu(); },
  });
}

/* ---------------- host menu ---------------- */

function requirePin(then) {
  const pin = state.config?.pin;
  if (!pin) return then();
  modal(`
    <h2>Host PIN</h2>
    <p>Enter the PIN to continue.</p>
    <input type="password" id="pin-in" inputmode="numeric" autocomplete="off" maxlength="8">
    <div class="err" id="pin-err"></div>
    <button class="btn primary" data-act="ok">Unlock</button>
    <button class="btn ghost" data-act="cancel">Cancel</button>`, '', {
    ok: () => {
      if ($('#pin-in').value === pin) { closeModal(); then(); }
      else { $('#pin-err').textContent = 'Wrong PIN'; $('#pin-in').value = ''; $('#pin-in').focus(); }
    },
    cancel: () => { closeModal(); resumeGame(); },
  });
  const input = $('#pin-in');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('[data-act="ok"]').click(); });
  setTimeout(() => input.focus(), 300);
}

function openHostMenu() {
  requirePin(() => {
    const canUndo = state.history.length > 0;
    modal(`
      <h2>Host menu</h2>
      <p>Player #${state.player} · ${state.winners.length} winner(s) recorded<br>Game time ${fmtClock(clockMs())} · ${state.player - 1} turns${state.player > 1 ? ` · ${(clockMs() / 1000 / (state.player - 1)).toFixed(1)}s per turn` : ''}</p>
      <div class="menu-list">
        <button class="btn" data-act="winners">Winners, payouts &amp; round times</button>
        <button class="btn" data-act="pause" ${state.clock?.start && !state.clock?.end ? '' : 'disabled'}>${state.clock?.pausedAt ? '▶ Resume game clock' : '⏸ Pause game clock'}</button>
        <button class="btn" data-act="undo" ${canUndo ? '' : 'disabled'}>Undo last turn</button>
        <button class="btn" data-act="reveal">Peek at board (host only)</button>
        ${hasNextRound() ? `<button class="btn" data-act="next">${state.phase === 'over' ? 'Start' : 'Skip to'} round ${state.planIdx + 2}</button>` : ''}
        <button class="btn danger" data-act="new">${roundNo() ? 'End game / edit rounds' : 'End game / new board'}</button>
        <button class="btn ghost" data-act="close">Back to game</button>
      </div>`, '', {
      winners: () => { closeModal(); renderWinners(); show('winners'); },
      undo: () => { closeModal(); undo(); },
      pause: () => { toggleClockPause(); closeModal(); openHostMenu(); },
      reveal: () => { closeModal(); peek(); },
      next: () => { if (state.phase === 'over') { closeModal(); startRound(state.planIdx + 1); } else confirmSkipRound(); },
      new: () => confirmNewBoard(),
      close: () => { closeModal(); resumeGame(); },
    });
  });
}

function resumeGame() {
  if (state.phase === 'over') return showGameOver();
  const o = state.turn.outcome;
  if (o && o.kind !== 'miss') presentOutcome();
}

function confirmSkipRound() {
  sfx.tensionStop();
  const next = state.planIdx + 1;
  modal(`
    <h2>Skip to round ${next + 1}?</h2>
    <p>Round ${next} ends now and its remaining prizes are not won. The winners list is kept.</p>
    <button class="btn danger" data-act="yes">End round ${next}, start round ${next + 1}</button>
    <button class="btn ghost" data-act="no">Cancel</button>`, '', {
    yes: () => { closeModal(); finishRound(false); startRound(next); },
    no: () => { closeModal(); openHostMenu(); },
  });
}

function confirmNewBoard() {
  sfx.tensionStop();
  modal(`
    <h2>End this game?</h2>
    <p>The current board will be discarded. The winners list is kept.</p>
    <button class="btn danger" data-act="yes">End game &amp; go to setup</button>
    <button class="btn ghost" data-act="no">Cancel</button>`, '', {
    yes: () => {
      closeModal();
      clearTimeout(missTimer); busy = false; endHandoff();
      if (state.phase === 'playing') finishRound(false);
      state.phase = 'setup';
      state.turn = { flipped: [], outcome: null };
      editIdx = state.planIdx;
      save();
      renderSetup();
      show('setup');
    },
    no: () => { closeModal(); openHostMenu(); },
  });
}

function undo() {
  sfx.tensionStop();
  const prev = state.history.pop();
  if (!prev) return;
  clearTimeout(missTimer); busy = false; endHandoff();
  if (state.phase === 'over' && state.rounds?.length) state.rounds.pop();   // un-finish the round
  Object.assign(state, prev);
  state.turn = { flipped: [], outcome: null };
  if (state.phase === 'playing' && state.clock) state.clock.end = null;
  resetTurnTimer();
  save();
  renderBoard();
  defaultStatus();
  setStatus(`Undone — Player #${state.player}'s turn again`);
}

function peek() {
  const board = $('#board');
  board.querySelectorAll('.card').forEach((el) => el.classList.add('up'));
  busy = true;
  setStatus('Host peek — tap anywhere to hide', 'hot');
  const hide = () => {
    document.removeEventListener('pointerdown', hide, true);
    busy = false;
    renderBoard();
    defaultStatus();
    resumeGame();
  };
  setTimeout(() => document.addEventListener('pointerdown', hide, true), 300);
}

/* ---------------- winners screen ---------------- */

function renderRounds() {
  const r = state.rounds || [];
  $('#round-list').innerHTML = r.length
    ? [...r].reverse().map((x) => `<div class="round-row">${roundSummaryHTML(x, true)}</div>`).join('')
    : '<p class="empty-note">No rounds yet. Each round is saved here when it ends.</p>';
}

function renderWinners() {
  renderRounds();
  const w = state.winners;
  const owed = w.filter((x) => !x.paid).reduce((s, x) => s + x.amount, 0);
  const paid = w.filter((x) => x.paid).reduce((s, x) => s + x.amount, 0);
  $('#totals').innerHTML = `
    <div class="tot"><div class="v">${w.length}</div><div class="l">Winners</div></div>
    <div class="tot"><div class="v">${fmt(owed)}</div><div class="l">Unpaid</div></div>
    <div class="tot"><div class="v">${fmt(paid)}</div><div class="l">Paid</div></div>`;

  const list = $('#win-list');
  if (!w.length) { list.innerHTML = '<p class="empty-note">No winners yet.</p>'; return; }
  list.innerHTML = [...w].reverse().map((x) => {
    const t = new Date(x.time);
    return `<div class="win-row ${x.paid ? 'paid' : ''}" data-id="${x.id}">
      <div>
        <input class="nm" type="text" value="${esc(x.name)}" aria-label="Winner name">
        <div class="meta">${x.round ? `Round ${x.round} · ` : ''}${typeName(x.type)} · ${t.toLocaleDateString()} ${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
      </div>
      <div class="amt ${x.type === 'jackpot' ? 'jp' : ''}">${fmt(x.amount)}</div>
      <label class="paid-toggle"><input type="checkbox" ${x.paid ? 'checked' : ''}> Paid</label>
    </div>`;
  }).join('');

  list.querySelectorAll('.win-row').forEach((row) => {
    const rec = state.winners.find((x) => x.id === row.dataset.id);
    row.querySelector('input[type=checkbox]').addEventListener('change', (e) => {
      rec.paid = e.target.checked; save(); renderWinners();
    });
    row.querySelector('.nm').addEventListener('change', (e) => {
      const v = e.target.value.trim();
      if (v) { rec.name = v; save(); } else e.target.value = rec.name;
    });
  });
}

function exportCSV() {
  const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
  const rows = [['Name', 'Round', 'Type', 'Amount', 'Time', 'Paid']]
    .concat(state.winners.map((w) => [w.name, w.round || '', w.type, w.amount, new Date(w.time).toLocaleString(), w.paid ? 'yes' : 'no']));
  const csv = rows.map((r) => r.map(q).join(',')).join('\r\n');
  const blob = new Blob(['﻿' + csv], { type: 'text/csv' });
  const name = `winners-${new Date().toISOString().slice(0, 10)}.csv`;
  const file = new File([blob], name, { type: 'text/csv' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: 'Winners list' }).catch(() => download(blob, name));
  } else download(blob, name);
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function clearWinners() {
  modal(`
    <h2>Clear winners list?</h2>
    <p>This permanently deletes all ${state.winners.length} winner record(s). Export a CSV first if you need them.</p>
    <button class="btn danger" data-act="yes">Delete all</button>
    <button class="btn ghost" data-act="no">Cancel</button>`, '', {
    yes: () => { state.winners = []; state.history = []; save(); closeModal(); renderWinners(); },
    no: closeModal,
  });
}

/* ---------------- modal ---------------- */

function modal(html, cls, actions) {
  const card = $('#modal-card');
  card.className = 'modal-card ' + (cls || '');
  card.innerHTML = html;
  card.querySelectorAll('[data-act]').forEach((b) => {
    b.addEventListener('click', () => actions[b.dataset.act]?.());
  });
  $('#modal').hidden = false;
}
function closeModal() { $('#modal').hidden = true; $('#modal-card').innerHTML = ''; }

/* ---------------- wake lock ---------------- */

let wakeLock = null;
async function requestWakeLock() {
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch { /* not allowed */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !$('#game').hidden) requestWakeLock(); });

/* ---------------- sound effects (Web Audio, no files) ---------------- */

const sfx = (() => {
  let ctx = null, master = null, fx = null, noiseBuf = null, tension = null;
  let muted = false;
  const FX_LEVEL = 2.5;      // effects must stand out over the music
  try { muted = localStorage.getItem('flipmatch.muted') === '1'; } catch { /* ignore */ }

  function init() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume().then(musicUpdate).catch(() => {}); else musicUpdate(); return true; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    // iOS: play even when the ringer/silent switch is on (Safari 16.4+)
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* ignore */ }
    ctx = new AC();
    ctx.onstatechange = () => musicUpdate();
    master = ctx.createGain(); master.gain.value = 0.7; master.connect(ctx.destination);
    // effects get their own louder path, with a limiter so big moments don't distort
    fx = ctx.createGain(); fx.gain.value = FX_LEVEL;
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -8; lim.knee.value = 4; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.12;
    fx.connect(lim).connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    if (ctx.state === 'suspended') ctx.resume().then(musicUpdate).catch(() => {}); else musicUpdate();
    return true;
  }
  const ready = () => !muted && ctx && ctx.state === 'running';

  function tone(freq, t, dur, { type = 'sine', vol = 0.3, to = null, attack = 0.005, out = null } = {}) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out || fx); o.start(t); o.stop(t + dur + 0.05);
  }
  function noise(t, dur, { vol = 0.3, freq = 3000, q = 1, type = 'bandpass', to = null, out = null } = {}) {
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = noiseBuf; f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(out || fx); src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.05);
  }

  /* ---- background music: public-domain carols, synthesized ---- */
  const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const freqOf = (n) => { const m = /^([A-G])(#?)(\d)$/.exec(n); const midi = 12 * (+m[3] + 1) + NOTE[m[1]] + (m[2] ? 1 : 0); return 440 * 2 ** ((midi - 69) / 12); };
  // chord tones (bass octave); D and E are dominant-style (F#, G#) for a brighter pull
  const CHORD = {
    C: ['C3', 'E3', 'G3'], F: ['F2', 'A2', 'C3'], G: ['G2', 'B2', 'D3'],
    D: ['D3', 'F#3', 'A3'], E: ['E3', 'G#3', 'B3'], A: ['A2', 'C3', 'E3'],
  };
  // each bar: [chord, "note:beats ..."]; "r" is a rest. beats = beats per bar.
  const SONGS = [
    { name: 'Jingle Bells', bpm: 152, beats: 4, bars: [
      // verse — Dashing through the snow
      ['C', 'G4:1 E5:1 D5:1 C5:1'], ['C', 'G4:3 G4:.5 G4:.5'], ['C', 'G4:1 E5:1 D5:1 C5:1'], ['F', 'A4:4'],
      ['F', 'A4:1 F5:1 E5:1 D5:1'], ['G', 'B4:4'], ['G', 'G5:1 G5:1 F5:1 D5:1'], ['C', 'E5:4'],
      ['C', 'G4:1 E5:1 D5:1 C5:1'], ['C', 'G4:4'], ['C', 'G4:1 E5:1 D5:1 C5:1'], ['F', 'A4:3 A4:1'],
      ['F', 'A4:1 F5:1 E5:1 D5:1'], ['G', 'G5:1 G5:1 G5:1 G5:1'], ['G', 'A5:1 G5:1 F5:1 D5:1'], ['C', 'C5:2 r:2'],
      // chorus — Jingle bells, jingle bells
      ['C', 'E5:1 E5:1 E5:2'], ['C', 'E5:1 E5:1 E5:2'], ['C', 'E5:1 G5:1 C5:1.5 D5:.5'], ['C', 'E5:4'],
      ['F', 'F5:1 F5:1 F5:1.5 F5:.5'], ['C', 'F5:1 E5:1 E5:1 E5:.5 E5:.5'], ['D', 'E5:1 D5:1 D5:1 E5:1'], ['G', 'D5:2 G5:2'],
      ['C', 'E5:1 E5:1 E5:2'], ['C', 'E5:1 E5:1 E5:2'], ['C', 'E5:1 G5:1 C5:1.5 D5:.5'], ['C', 'E5:4'],
      ['F', 'F5:1 F5:1 F5:1 F5:1'], ['C', 'F5:1 E5:1 E5:1 E5:.5 E5:.5'], ['G', 'G5:1 G5:1 F5:1 D5:1'], ['C', 'C5:4'],
    ] },
    { name: 'We Wish You a Merry Christmas', bpm: 168, beats: 3, bars: [
      ['G', 'r:2 G4:1'],
      ['C', 'C5:1 C5:.5 D5:.5 C5:.5 B4:.5'], ['F', 'A4:1 A4:1 A4:1'], ['D', 'D5:1 D5:.5 E5:.5 D5:.5 C5:.5'], ['G', 'B4:1 G4:1 G4:1'],
      ['E', 'E5:1 E5:.5 F5:.5 E5:.5 D5:.5'], ['A', 'C5:1 A4:1 G4:.5 G4:.5'], ['G', 'A4:1 D5:1 B4:1'], ['C', 'C5:2 G4:1'],
      ['C', 'C5:1 C5:.5 D5:.5 C5:.5 B4:.5'], ['F', 'A4:1 A4:1 A4:1'], ['D', 'D5:1 D5:.5 E5:.5 D5:.5 C5:.5'], ['G', 'B4:1 G4:1 G4:1'],
      ['E', 'E5:1 E5:.5 F5:.5 E5:.5 D5:.5'], ['A', 'C5:1 A4:1 G4:.5 G4:.5'], ['G', 'A4:1 D5:1 B4:1'], ['C', 'C5:2 G4:1'],
      // Good tidings we bring
      ['C', 'C5:1 C5:1 C5:1'], ['G', 'B4:2 B4:1'], ['A', 'C5:1 B4:1 A4:1'], ['G', 'G4:2 D5:1'],
      ['C', 'E5:1 D5:1 C5:1'], ['C', 'G5:1 G4:1 G4:.5 G4:.5'], ['G', 'A4:1 D5:1 B4:1'], ['C', 'C5:3'],
    ] },
  ];
  // Flatten a song into timed events (seconds from song start).
  function compile(song) {
    const spb = 60 / song.bpm, ev = [], B = song.beats;
    song.bars.forEach(([chord, mel], bi) => {
      const bar = bi * B;
      let b = 0;
      mel.split(' ').forEach((tok) => {
        const [n, d] = tok.split(':');
        if (n !== 'r') ev.push({ t: (bar + b) * spb, k: 'mel', f: freqOf(n), d: +d * spb });
        b += +d;
      });
      const tones = CHORD[chord].map(freqOf);
      // oom-pah: bass on 1 (and 3 in 4/4, alternating to the 5th), chord stabs on the other beats
      for (let q = 0; q < B; q++) {
        const at = (bar + q) * spb;
        if (q === 0) { ev.push({ t: at, k: 'bass', f: tones[0], d: spb * 0.9 }); ev.push({ t: at, k: 'kick' }); }
        else if (B === 4 && q === 2) { ev.push({ t: at, k: 'bass', f: tones[2] / 2, d: spb * 0.9 }); ev.push({ t: at, k: 'kick' }); }
        else ev.push({ t: at, k: 'stab', fs: tones.map((f) => f * 2), d: spb * 0.35 });
      }
      for (let h = 0; h < B * 2; h++) ev.push({ t: (bar + h / 2) * spb, k: 'bell', v: h % 2 ? 0.04 : (h === 0 ? 0.1 : 0.07) });
    });
    return { ev: ev.sort((a, b) => a.t - b.t), len: (song.bars.length * B + B) * spb };   // + 1 bar breather
  }
  const COMPILED = SONGS.map(compile);
  let musicOn = true, musicWanted = false, music = null, musicBus = null, duckTimer = null;
  // The host's own song (see "own music" below). Played instead of the carols when set.
  let own = null;            // { el, url, node }
  const OWN_LEVEL = 0.3;     // finished songs are much louder than the synth carols
  function dropOwn() {
    if (!own) return;
    const o = own; own = null;
    o.el.pause(); if (o.node) o.node.disconnect();
    o.el.removeAttribute('src'); URL.revokeObjectURL(o.url);
  }
  try { musicOn = localStorage.getItem('flipmatch.music') !== '0'; } catch { /* ignore */ }

  function musicStart() {
    if (music || !ready()) return;
    if (!musicBus) { musicBus = ctx.createGain(); musicBus.connect(master); }
    musicBus.gain.cancelScheduledValues(ctx.currentTime);
    musicBus.gain.setValueAtTime(0.0001, ctx.currentTime);
    musicBus.gain.exponentialRampToValueAtTime(0.55, ctx.currentTime + 1.5);
    if (own) {
      const o = own;
      if (!o.node) {
        const g = ctx.createGain(); g.gain.value = OWN_LEVEL; g.connect(musicBus);
        ctx.createMediaElementSource(o.el).connect(g); o.node = g;
      }
      music = { own: o };
      // if the browser refuses to play yet, forget it so the next tap tries again
      o.el.play().catch(() => { if (music?.own === o) music = null; });
      return;
    }
    music = { song: 0, idx: 0, t0: ctx.currentTime + 0.1 };
    music.timer = setInterval(() => {
      const ahead = ctx.currentTime + 0.3;
      for (;;) {
        const c = COMPILED[music.song];
        if (music.idx >= c.ev.length) { music.t0 += c.len; music.song = (music.song + 1) % COMPILED.length; music.idx = 0; continue; }
        const e = c.ev[music.idx], at = music.t0 + e.t;
        if (at > ahead) break;
        music.idx++;
        if (at < ctx.currentTime - 0.05) continue;   // tab was asleep — skip, don't burst
        if (e.k === 'mel') {
          // glockenspiel-style lead: bright attack, ringing tail
          tone(e.f, at, Math.max(0.3, e.d * 1.5), { type: 'triangle', vol: 0.15, out: musicBus });
          tone(e.f * 2, at, Math.max(0.25, e.d * 1.1), { type: 'sine', vol: 0.06, out: musicBus });
          tone(e.f * 4, at, 0.18, { type: 'sine', vol: 0.025, out: musicBus });
          tone(e.f, at, Math.max(0.12, e.d * 0.8), { type: 'square', vol: 0.018, out: musicBus });
        } else if (e.k === 'bass') {
          tone(e.f, at, e.d, { type: 'triangle', vol: 0.22, out: musicBus, attack: 0.008 });
        } else if (e.k === 'stab') {
          e.fs.forEach((f) => tone(f, at, e.d, { type: 'triangle', vol: 0.045, out: musicBus, attack: 0.006 }));
        } else if (e.k === 'kick') {
          tone(110, at, 0.14, { type: 'sine', vol: 0.22, to: 45, out: musicBus });
        } else {
          noise(at, 0.07, { vol: e.v, freq: 8500, q: 5, out: musicBus });
        }
      }
    }, 60);
  }
  function musicStop() {
    if (!music) return;
    clearInterval(music.timer);
    const o = music.own; music = null;
    if (o) setTimeout(() => { if (music?.own !== o) o.el.pause(); }, 450);   // after the fade-out
    const t = ctx.currentTime;
    musicBus.gain.cancelScheduledValues(t); musicBus.gain.setValueAtTime(Math.max(0.0001, musicBus.gain.value), t);
    musicBus.gain.exponentialRampToValueAtTime(0.0001, t + 0.4);
  }
  function musicUpdate() {
    if (musicWanted && musicOn && ready() && !(own && document.hidden)) musicStart(); else musicStop();
  }
  // Lower the music under big moments, then bring it back.
  function duck(seconds) {
    if (!music || !musicBus) return;
    clearTimeout(duckTimer);
    const t = ctx.currentTime;
    musicBus.gain.cancelScheduledValues(t); musicBus.gain.setValueAtTime(Math.max(0.0001, musicBus.gain.value), t);
    musicBus.gain.exponentialRampToValueAtTime(0.06, t + 0.25);
    if (seconds) duckTimer = setTimeout(unduck, seconds * 1000);
  }
  function unduck() {
    if (!music || !musicBus) return;
    const t = ctx.currentTime;
    musicBus.gain.cancelScheduledValues(t); musicBus.gain.setValueAtTime(Math.max(0.0001, musicBus.gain.value), t);
    musicBus.gain.exponentialRampToValueAtTime(0.55, t + 1.2);
  }

  // sleigh-bell shake
  function jingle(t, n = 6, gap = 0.07, vol = 0.18) {
    for (let i = 0; i < n; i++) {
      noise(t + i * gap, 0.12, { vol, freq: 7000 + Math.random() * 2500, q: 6 });
      tone(2600 + Math.random() * 900, t + i * gap, 0.15, { type: 'triangle', vol: vol * 0.35 });
    }
  }
  // bell tone (two partials)
  function bell(freq, t, dur = 1.2, vol = 0.25) {
    tone(freq, t, dur, { type: 'sine', vol });
    tone(freq * 2.76, t, dur * 0.5, { type: 'sine', vol: vol * 0.25 });
    tone(freq * 5.4, t, dur * 0.25, { type: 'sine', vol: vol * 0.1 });
  }

  const api = {
    get muted() { return muted; },
    setMuted(m) {
      muted = m;
      try { localStorage.setItem('flipmatch.muted', m ? '1' : '0'); } catch { /* ignore */ }
      if (m) { api.tensionStop(); musicStop(); } else init();
    },
    get musicOn() { return musicOn; },
    setMusic(on) {
      musicOn = on;
      try { localStorage.setItem('flipmatch.music', on ? '1' : '0'); } catch { /* ignore */ }
      if (on) init(); musicUpdate();
    },
    // blob: the host's own song, or null for the built-in carols
    setOwnMusic(blob) {
      musicStop(); dropOwn();
      if (blob) {
        const url = URL.createObjectURL(blob), el = new Audio(url);
        el.loop = true; el.preload = 'auto';
        const o = own = { el, url, node: null };
        el.addEventListener('error', () => { if (own === o) { musicStop(); dropOwn(); musicUpdate(); } });   // can't play it: back to carols
      }
      musicUpdate();
    },
    musicUpdate,
    // music plays only while the game board is on screen
    setMusicWanted(w) { musicWanted = w; musicUpdate(); },
    unlock: init,
    flip() {
      if (!ready()) return; const t = ctx.currentTime;
      noise(t, 0.12, { vol: 0.35, freq: 1200, to: 4000, q: 0.8 });
      tone(900, t + 0.02, 0.06, { type: 'triangle', vol: 0.08 });
    },
    miss() {
      if (!ready()) return; const t = ctx.currentTime;
      duck(0.9);
      tone(330, t, 0.22, { type: 'square', vol: 0.15, to: 250 });
      tone(247, t + 0.22, 0.35, { type: 'square', vol: 0.15, to: 165 });
    },
    bokya() {
      if (!ready()) return; const t = ctx.currentTime;
      duck(1);
      tone(140, t, 0.5, { type: 'sine', vol: 0.5, to: 45 });
      noise(t, 0.25, { vol: 0.4, freq: 300, type: 'lowpass' });
      tone(220, t + 0.15, 0.5, { type: 'sawtooth', vol: 0.06, to: 110 });
    },
    win() {
      if (!ready()) return; const t = ctx.currentTime;
      duck(2.2);
      jingle(t, 8);
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => bell(f, t + 0.1 + i * 0.12, 1.2, 0.22));
    },
    // sour face: puckering squeak, wobbly "bleugh", then a short happy chime
    asim() {
      if (!ready()) return; const t = ctx.currentTime;
      duck(2.6);
      tone(420, t, 0.32, { type: 'triangle', vol: 0.28, to: 1500, attack: 0.02 });
      noise(t + 0.3, 0.09, { vol: 0.3, freq: 2600, q: 3 });                    // lip smack
      for (let i = 0; i < 7; i++) {                                              // shudder, sliding down
        const f = 640 * 0.86 ** i;
        tone(f * (i % 2 ? 1.18 : 1), t + 0.42 + i * 0.09, 0.12, { type: 'sawtooth', vol: 0.2, to: f * (i % 2 ? 0.9 : 1.12), attack: 0.01 });
      }
      [659.25, 783.99, 1046.5].forEach((f, i) => bell(f, t + 1.2 + i * 0.11, 1.1, 0.22));
      jingle(t + 1.4, 6);
    },
    // drumroll + rising tension while the player picks the 3rd jackpot card
    tensionStart() {
      if (!ready() || tension) return;
      duck(0);
      const start = ctx.currentTime;
      const riser = ctx.createOscillator(), rg = ctx.createGain(), lfo = ctx.createOscillator(), lg = ctx.createGain();
      riser.type = 'sawtooth'; riser.frequency.setValueAtTime(110, start);
      riser.frequency.exponentialRampToValueAtTime(440, start + 12);
      lfo.frequency.value = 7; lg.gain.value = 6; lfo.connect(lg).connect(riser.frequency);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400;
      rg.gain.setValueAtTime(0.0001, start); rg.gain.exponentialRampToValueAtTime(0.06, start + 1.5);
      rg.gain.linearRampToValueAtTime(0.12, start + 12);
      riser.connect(lp).connect(rg).connect(fx); riser.start(); lfo.start();
      let next = start, i = 0;
      const timer = setInterval(() => {
        // schedule snare hits ~150ms ahead; roll speeds up over time
        while (next < ctx.currentTime + 0.15) {
          const el = next - start;
          const gap = Math.max(0.045, 0.11 - el * 0.006);
          noise(next, 0.08, { vol: 0.12 + Math.min(0.2, el * 0.015) + (i % 2 ? 0 : 0.05), freq: 1800, q: 0.7 });
          if (i % 8 === 0) tone(70, next, 0.25, { type: 'sine', vol: 0.35, to: 40 });   // heartbeat kick
          next += gap; i++;
        }
      }, 40);
      tension = { riser, lfo, rg, timer };
    },
    tensionStop() {
      if (!tension) return;
      const { riser, lfo, rg, timer } = tension; tension = null;
      clearInterval(timer);
      const t = ctx.currentTime;
      rg.gain.cancelScheduledValues(t); rg.gain.setValueAtTime(rg.gain.value, t); rg.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
      riser.stop(t + 0.2); lfo.stop(t + 0.2);
      duckTimer = setTimeout(unduck, 1500);   // jackpot/trombone will re-duck if they follow
    },
    jackpot() {
      if (!ready()) return; const t = ctx.currentTime;
      duck(4.5);
      noise(t, 2.5, { vol: 0.35, freq: 6000, type: 'highpass' });            // cymbal crash
      tone(60, t, 0.6, { type: 'sine', vol: 0.6, to: 35 });                      // boom
      // brass fanfare: G C E G — C E G C chord
      const fan = [[392, 0], [523.25, 0.16], [659.25, 0.32], [783.99, 0.48]];
      fan.forEach(([f, d]) => { tone(f, t + d, 0.3, { type: 'sawtooth', vol: 0.09 }); tone(f / 2, t + d, 0.3, { type: 'square', vol: 0.04 }); });
      [523.25, 659.25, 783.99, 1046.5].forEach((f) => tone(f, t + 0.7, 1.8, { type: 'sawtooth', vol: 0.06, attack: 0.03 }));
      tone(130.8, t + 0.7, 1.8, { type: 'square', vol: 0.07, attack: 0.03 });
      jingle(t + 0.7, 18, 0.08, 0.2);
      [1046.5, 1318.5, 1568, 2093].forEach((f, i) => bell(f, t + 1.0 + i * 0.1, 1.5, 0.15));
      [1046.5, 1318.5, 1568, 2093, 1568, 2093].forEach((f, i) => bell(f, t + 2.0 + i * 0.08, 1.2, 0.1));
    },
    tick(urgent) {
      if (!ready()) return; const t = ctx.currentTime;
      tone(urgent ? 1400 : 1000, t, 0.06, { type: 'square', vol: urgent ? 0.06 : 0.04 });
    },
    buzzer() {
      if (!ready()) return; const t = ctx.currentTime;
      duck(1.5);
      tone(140, t, 0.6, { type: 'sawtooth', vol: 0.12 }); tone(147, t, 0.6, { type: 'square', vol: 0.06 });
    },
    sadTrombone() {
      if (!ready()) return; const t = ctx.currentTime;
      duck(2.8);
      [[311, 0, 0.35], [294, 0.4, 0.35], [277, 0.8, 0.35], [262, 1.2, 1.0]].forEach(([f, d, len]) => {
        tone(f, t + d, len, { type: 'sawtooth', vol: 0.09, to: d === 1.2 ? 240 : f * 0.98, attack: 0.04 });
      });
    },
    gameOver() {
      if (!ready()) return; const t = ctx.currentTime;
      duck(3.5);
      // "We wish you a Merry Christmas" opening phrase on bells
      const G4 = 392, C5 = 523.25, D5 = 587.33, E5 = 659.25, B4 = 493.88, A4 = 440;
      [[G4, 0], [C5, .35], [C5, .52], [D5, .7], [C5, .87], [B4, 1.05], [A4, 1.4], [A4, 1.75]]
        .forEach(([f, d]) => bell(f, t + d, 0.9, 0.22));
      jingle(t + 1.9, 10);
    },
  };
  return api;
})();

// Browsers only allow audio after a tap — unlock on the first one.
// On touch screens the unlock only counts on finger-up (touchend/click), so listen to all of them.
['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'].forEach((ev) =>
  document.addEventListener(ev, () => { if (!sfx.muted) sfx.unlock(); }, { capture: true, passive: true }));
// iOS pauses audio when the app goes to the background; pick it back up when we return.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !sfx.muted) sfx.unlock(); else sfx.musicUpdate(); });

/* ---------------- own music ---------------- */

// The host can pick a song from this device. It is kept in this browser's own storage (IndexedDB)
// and never uploaded, so it has to be picked once on each device.
const ownMusic = (() => {
  const MAX_MB = 40;
  function store(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('flipmatch', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('music');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('music', mode), req = fn(tx.objectStore('music'));
        tx.oncomplete = () => { db.close(); resolve(req.result); };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
  }
  // resolves to whether this browser can play the file
  function playable(blob) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob), el = new Audio();
      const done = (ok) => { clearTimeout(timer); URL.revokeObjectURL(url); resolve(ok); };
      const timer = setTimeout(() => done(false), 10000);
      el.onloadedmetadata = () => done(true); el.onerror = () => done(false);
      el.preload = 'metadata'; el.src = url; el.load();
    });
  }
  function render(name) {
    $('#own-music-name').textContent = name ? `Playing your song: ${name}` : 'Playing the built-in Christmas carols.';
    $('#own-music-pick').textContent = name ? 'Choose a different song' : 'Use my own music';
    $('#own-music-clear').hidden = !name;
  }
  return {
    async load() {
      try {
        const rec = await store('readonly', (s) => s.get('song'));
        if (rec) { sfx.setOwnMusic(new Blob([rec.data], { type: rec.type })); render(rec.name); }
      } catch { /* storage blocked: carols */ }
    },
    async pick(file) {
      const err = $('#own-music-err'); err.textContent = '';
      if (file.size > MAX_MB * 1024 * 1024) { err.textContent = `That file is too big. Pick one under ${MAX_MB} MB.`; return; }
      if (!(await playable(file))) { err.textContent = "This device can't play that file. Try an MP3 or M4A."; return; }
      const data = await file.arrayBuffer();
      sfx.setOwnMusic(new Blob([data], { type: file.type })); render(file.name);
      try {
        await store('readwrite', (s) => s.put({ name: file.name, type: file.type, data }, 'song'));
        navigator.storage?.persist?.().catch(() => {});   // ask the browser not to clear it
      } catch { err.textContent = "The song will play now, but couldn't be saved. You'll need to pick it again after a refresh."; }
    },
    async clear() {
      $('#own-music-err').textContent = '';
      sfx.setOwnMusic(null); render(null);
      try { await store('readwrite', (s) => s.delete('song')); } catch { /* nothing saved */ }
    },
  };
})();
$('#own-music-pick').addEventListener('click', () => $('#own-music-file').click());
$('#own-music-file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) ownMusic.pick(f); });
$('#own-music-clear').addEventListener('click', () => ownMusic.clear());
ownMusic.load();

function renderMusicBtn() {
  const b = $('#music-btn');
  b.classList.toggle('off', !sfx.musicOn);
  b.setAttribute('aria-label', sfx.musicOn ? 'Music on — tap to turn off' : 'Music off — tap to turn on');
}

function renderSoundBtn() {
  const b = $('#sound-btn');
  b.textContent = sfx.muted ? '🔇' : '🔊';
  b.setAttribute('aria-label', sfx.muted ? 'Sound off — tap to turn on' : 'Sound on — tap to mute');
}

/* ---------------- snow ---------------- */

(function makeSnow() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = $('#snow');
  const n = Math.min(60, Math.round(innerWidth / 18));
  let html = '';
  for (let i = 0; i < n; i++) {
    const size = 8 + Math.random() * 14;
    html += `<span class="flake" style="left:${Math.random() * 100}%;font-size:${size}px;opacity:${0.35 + Math.random() * 0.55};` +
      `animation-duration:${8 + Math.random() * 12}s;animation-delay:${-Math.random() * 20}s;--drift:${Math.round(Math.random() * 80 - 40)}px">❄</span>`;
  }
  box.innerHTML = html;
})();

/* ---------------- game clock & turn timer ---------------- */

const fmtClock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function clockMs() {
  const c = state.clock;
  if (!c || !c.start) return 0;
  const stop = c.end || c.pausedAt || Date.now();
  return stop - c.start - (c.paused || 0);
}
function toggleClockPause() {
  const c = state.clock;
  if (!c || !c.start || c.end) return;
  if (c.pausedAt) { c.paused += Date.now() - c.pausedAt; c.pausedAt = null; }
  else c.pausedAt = Date.now();
  save();
}
function finishRound(finished) {
  const c = state.clock;
  if (!c || !c.start) return;                    // never started — nothing to record
  if (c.pausedAt) { c.paused += Date.now() - c.pausedAt; c.pausedAt = null; }
  c.end = Date.now();
  const cfg = state.config, turns = state.player - 1;
  const ms = clockMs();
  state.rounds = state.rounds || [];
  state.rounds.push({
    no: roundNo(), at: new Date().toISOString(), finished, ms, turns,
    secPerTurn: turns ? ms / 1000 / turns : 0,
    wins: state.cards.length ? state.winners.filter((w) => new Date(w.time).getTime() >= c.start).length : 0,
    cards: state.cards.length,
    pairs: cfg.prizes.reduce((s, p) => s + p.pairs, 0),
    jackpots: cfg.jackpots.reduce((s, j) => s + j.count, 0),
    asim: asimPairs(cfg), bokya: cfg.bokya, numbers: cfg.numbers, bokyaStay: !!cfg.bokyaStay, turnLimit: cfg.turnLimit || 0,
  });
  if (state.rounds.length > 50) state.rounds.shift();
}
function roundSummaryHTML(r, withDate) {
  if (!r) return '';
  const d = new Date(r.at);
  return `<div class="big">${withDate && r.no ? `Round ${r.no} · ` : ''}⏱ ${fmtClock(r.ms)} · ${r.turns} turns · ${r.secPerTurn.toFixed(1)}s/turn</div>
    <div class="meta">${withDate ? `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ` : ''}${r.finished ? 'finished' : 'ended early'} · ${r.wins} win(s) · ${r.cards} cards (${r.pairs} pairs, ${r.jackpots} jackpots, ${r.asim ? `${r.asim} ASIM pairs, ` : ''}${r.bokya} Bokya) · numbers ${{ off: 'off', order: 'in order', random: 'scattered' }[r.numbers] || (r.numbers ? 'on' : 'off')} · Bokya ${r.bokyaStay ? 'stay up' : 'flip back'} · turn timer ${r.turnLimit ? r.turnLimit + 's' : 'off'}</div>`;
}

let turnLeft = 0, lastTickSec = null, lastFrame = Date.now();
function resetTurnTimer() { turnLeft = (state.config?.turnLimit || 0) * 1000; lastTickSec = null; }
function turnTimerRunning() {
  return state.phase === 'playing' && (state.config?.turnLimit || 0) > 0 && !$('#game').hidden &&
    !state.turn.outcome && !busy && Date.now() >= handoffUntil && $('#modal').hidden && !rotateHintShowing();
}
setInterval(() => {
  const now = Date.now(), dt = now - lastFrame; lastFrame = now;
  // game clock
  const clk = $('#game-clock');
  clk.hidden = state.config?.showClock === false;
  clk.textContent = `${state.clock?.pausedAt ? '⏸' : '⏱'} ${fmtClock(clockMs())}`;
  clk.classList.toggle('paused', !!state.clock?.pausedAt);
  // turn timer
  const limit = (state.config?.turnLimit || 0) * 1000;
  const box = $('#turn-timer');
  box.hidden = !(limit > 0 && state.phase === 'playing');
  if (box.hidden) return;
  if (turnTimerRunning() && !state.clock?.pausedAt) {
    turnLeft = Math.max(0, turnLeft - Math.min(dt, 500));
    const sec = Math.ceil(turnLeft / 1000);
    if (sec <= 5 && sec > 0 && sec !== lastTickSec) { sfx.tick(sec <= 3); lastTickSec = sec; }
    if (turnLeft <= 0) {
      sfx.tensionStop();
      document.querySelectorAll('.card.flash').forEach((el) => el.classList.remove('flash'));
      resolve({ kind: 'miss', timeout: true });
    }
  }
  const frac = limit ? turnLeft / limit : 0;
  $('#tt-bar').style.width = (frac * 100).toFixed(1) + '%';
  $('#tt-num').textContent = `⏳ ${Math.ceil(turnLeft / 1000)}s`;
  box.classList.toggle('warn', frac <= 0.5 && frac > 0.25);
  box.classList.toggle('danger', frac <= 0.25);
}, 100);

/* ---------------- toast ---------------- */

let toastTimer = null;
function toast(msg) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 6000);
}

/* ---------------- full screen ---------------- */

const fullscreen = (() => {
  const el = document.documentElement;
  const standalone = matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone === true;
  const canRequest = !!(el.requestFullscreen || el.webkitRequestFullscreen);
  const api = {
    supported: canRequest && !standalone,
    canRequest, standalone,
    active: () => !!(document.fullscreenElement || document.webkitFullscreenElement),
    enter(explain = false) {
      if (api.active()) return;
      if (!api.supported) { if (explain) api.explain(); return; }
      const fail = (err) => { if (explain) toast(`Full screen was blocked by the browser${err && err.message ? ': ' + err.message : ''}. Try the button again, or press F11 (Windows) / Ctrl+Cmd+F (Mac).`); };
      try {
        const r = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : el.webkitRequestFullscreen();
        if (r && r.catch) r.catch(fail);
      } catch (err) { fail(err); }
    },
    explain() {
      toast(api.standalone
        ? 'The installed app is already full screen.'
        : 'This browser doesn\'t allow web pages to go full screen (iPhone Safari). Use Share → Add to Home Screen, then open it from the home screen.');
    },
    exit() {
      if (!api.active()) return;
      try {
        const r = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
        if (r && r.catch) r.catch(() => {});
      } catch { /* ignore */ }
    },
    toggle() { api.active() ? api.exit() : api.enter(true); },
  };
  return api;
})();

/* ---------------- landscape lock ---------------- */

// Android Chrome (full screen or installed app) can truly lock the rotation.
// Where the browser can't (iPhone Safari, normal browser tab), a "turn your phone sideways"
// screen covers the board while it's held upright, and the turn timer waits.
function orientationLock() {
  if (!state.config?.lockLandscape) return;
  try { const r = screen.orientation?.lock?.('landscape'); if (r && r.catch) r.catch(() => {}); } catch { /* not supported */ }
}
function orientationUnlock() {
  try { screen.orientation?.unlock?.(); } catch { /* not supported */ }
}
const rotateHintShowing = () => getComputedStyle($('#rotate-hint')).display !== 'none';

/* ---------------- wire up ---------------- */

$('#add-prize').addEventListener('click', () => { $('#prize-rows').appendChild(cfgRow('prize')); renderEmptyNotes(); updateSummary(); });
$('#add-jackpot').addEventListener('click', () => { $('#jackpot-rows').appendChild(cfgRow('jackpot')); renderEmptyNotes(); updateSummary(); });
$('#setup').addEventListener('input', updateSummary);
$('#round-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-round]'); if (b) selectRound(Number(b.dataset.round)); });
$('#add-round').addEventListener('click', addRound);
$('#remove-round').addEventListener('click', removeRound);
$('#start').addEventListener('click', () => startGame(0));
$('#start-here').addEventListener('click', () => startGame(editIdx));
$('#setup-winners').addEventListener('click', () => { renderWinners(); show('winners'); });
$('#board').addEventListener('click', (e) => {
  const el = e.target.closest('.card');
  if (el) onCardTap(Number(el.dataset.i));
});
$('#host-btn').addEventListener('click', () => { if (!busy) openHostMenu(); });
$('#winners-back').addEventListener('click', () => {
  if (state.phase === 'setup') { show('setup'); return; }
  show('game');
  resumeGame();
});
$('#export-csv').addEventListener('click', exportCSV);
$('#sound-btn').addEventListener('click', () => { sfx.setMuted(!sfx.muted); renderSoundBtn(); if (!sfx.muted) sfx.flip(); });
renderSoundBtn();
$('#music-btn').addEventListener('click', () => { sfx.setMusic(!sfx.musicOn); renderMusicBtn(); });
renderMusicBtn();
sfx.setMusicWanted(!$('#game').hidden);
$('#clear-winners').addEventListener('click', clearWinners);
$('#clear-rounds').addEventListener('click', () => {
  modal(`<h2>Clear round history?</h2><p>Deletes all saved round times.</p>
    <button class="btn danger" data-act="yes">Clear</button><button class="btn ghost" data-act="no">Cancel</button>`, '', {
    yes: () => { state.rounds = []; save(); closeModal(); renderRounds(); }, no: closeModal,
  });
});
window.addEventListener('resize', layoutBoard);
document.querySelectorAll('.fs-toggle').forEach((b) => b.addEventListener('click', () => fullscreen.toggle()));
['fullscreenchange', 'webkitfullscreenchange'].forEach((ev) => document.addEventListener(ev, () => {
  document.documentElement.classList.toggle('is-fullscreen', fullscreen.active());
  if (fullscreen.active() && !$('#game').hidden) orientationLock();   // lock only works once full screen
  document.querySelectorAll('.fs-toggle').forEach((b) => b.setAttribute('aria-label', fullscreen.active() ? 'Exit full screen' : 'Full screen'));
  setTimeout(layoutBoard, 150);
}));
// Installed app is already full screen: hide the controls there. Elsewhere keep them visible
// (if the browser can't do it, the button explains why instead of silently doing nothing).
document.documentElement.classList.toggle('no-fullscreen', fullscreen.standalone);
window.addEventListener('orientationchange', () => setTimeout(layoutBoard, 200));

// boot
resetTurnTimer();
$('#version').textContent = `Flip Match ${APP_VERSION}`;
renderSetup();
if (state.phase === 'setup' || !state.cards.length) {
  state.phase = 'setup';
  show('setup');
} else {
  show('game');
  renderBoard(true);
  if (state.phase === 'over') showGameOver();
  else if (state.turn.outcome) presentOutcome();
  else if (state.turn.flipped.length) evaluate();
  else defaultStatus();
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // When a new version takes over, reload once so this device runs it right away
  // (the game state is saved, so a reload doesn't lose anything).
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true; location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
}
