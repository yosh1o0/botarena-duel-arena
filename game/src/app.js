// BotArena UI: Arena (live duel), Replay (from seed), Leaderboard (round-robin),
// Version compare (same opponents, same seeds), Developer (bot interface + log
// export/import). Every screen is driven by the real engine in engine.js.

import {
  BUILTIN_BOTS, botById, makeParametricBot, playDuel, runLeaderboard,
  compareVersions, exportDuelLogJson, importDuelLogJson, START_CAPACITY,
} from './engine.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
const params = new URLSearchParams(location.search);

// ------------------------------------------------------------ custom bot lab

const PRESETS = {
  Volume: { marginShare: 0.18, minProfit: 1, reserve: 0, maxSize: 5 },
  Balanced: { marginShare: 0.5, minProfit: 2, reserve: 2, maxSize: 5 },
  Margin: { marginShare: 0.8, minProfit: 4, reserve: 4, maxSize: 4 },
  Sniper: { marginShare: 0.35, minProfit: 3, reserve: 8, maxSize: 3 },
};

function paramCardHtml(title, cls) {
  return `<div class="version-card ${cls}">
    <h3>${esc(title)}</h3>
    <div class="preset-row">${Object.keys(PRESETS).map((n) =>
      `<button class="btn small" data-preset="${n}">${n}</button>`).join('')}</div>
    <div class="param"><span>Margin share</span>
      <input type="range" data-param="marginShare" min="5" max="95" step="1"><output></output></div>
    <div class="param"><span>Min profit</span>
      <input type="range" data-param="minProfit" min="0" max="10" step="1"><output></output></div>
    <div class="param"><span>Capacity reserve</span>
      <input type="range" data-param="reserve" min="0" max="12" step="1"><output></output></div>
    <div class="param"><span>Max order size</span>
      <input type="range" data-param="maxSize" min="1" max="5" step="1"><output></output></div>
  </div>`;
}

/** Wire a parameter card to a params object; onChange fires on every edit. */
function wireParamCard(container, state, onChange) {
  const sync = () => {
    container.querySelectorAll('input[data-param]').forEach((input) => {
      const key = input.dataset.param;
      input.value = key === 'marginShare' ? Math.round(state[key] * 100) : state[key];
      input.nextElementSibling.textContent = key === 'marginShare' ? `${input.value}%` : input.value;
    });
  };
  container.querySelectorAll('input[data-param]').forEach((input) => {
    input.addEventListener('input', () => {
      const key = input.dataset.param;
      state[key] = key === 'marginShare' ? Number(input.value) / 100 : Number(input.value);
      sync();
      onChange();
    });
  });
  container.querySelectorAll('button[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      Object.assign(state, PRESETS[btn.dataset.preset]);
      sync();
      onChange();
    });
  });
  sync();
}

// ---------------------------------------------------------------- duel views

/**
 * One duel on screen: the log, how many of its 60 orders are revealed, and the
 * transport controls. Arena and Replay share this; Replay just starts finished.
 */
class DuelView {
  constructor(prefix, { showFinalResult }) {
    this.prefix = prefix;
    this.showFinalResult = showFinalResult;
    this.log = null;
    this.pointer = 0;
    this.timer = null;
    this.legShown = 0;
    $(`${prefix}-back`).addEventListener('click', () => this.seek(this.pointer - 1));
    $(`${prefix}-step`).addEventListener('click', () => this.seek(this.pointer + 1));
    $(`${prefix}-play`).addEventListener('click', () => this.togglePlay());
    $(`${prefix}-scrub`).addEventListener('input', (e) => this.seek(Number(e.target.value)));
  }

  load(log, pointer = 0) {
    this.stop();
    this.log = log;
    this.pointer = Math.max(0, Math.min(60, pointer));
    this.legShown = this.pointer > 30 ? 1 : 0;
    this.render();
  }

  seek(pointer) {
    if (!this.log) return;
    this.pointer = Math.max(0, Math.min(60, pointer));
    if (this.pointer >= 60) this.stop();
    this.render();
  }

  togglePlay() {
    if (this.timer) { this.stop(); this.render(); return; }
    if (this.pointer >= 60) this.pointer = 0;
    const speedEl = $(`${this.prefix}-speed`);
    const delay = speedEl ? Number(speedEl.value) : 700;
    this.timer = setInterval(() => this.seek(this.pointer + 1), delay);
    this.render();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Cumulative state after `pointer` revealed orders, from bot A's perspective. */
  stateAt(pointer) {
    const log = this.log;
    const totals = { a: 0, b: 0 };
    const legScore = { a: 0, b: 0 };
    let capacity = { a: START_CAPACITY, b: START_CAPACITY };
    let leg = 0;
    for (let n = 0; n < pointer; n++) {
      leg = Math.floor(n / 30);
      const ev = log.legs[leg].events[n % 30];
      if (n % 30 === 0) { legScore.a = 0; legScore.b = 0; }
      // In leg 1 bot A sits in seat 0; in leg 2 the seats are swapped.
      const seatOfA = leg === 0 ? 0 : 1;
      legScore.a = ev.scoreAfter[seatOfA];
      legScore.b = ev.scoreAfter[1 - seatOfA];
      capacity = { a: ev.capacityAfter[seatOfA], b: ev.capacityAfter[1 - seatOfA] };
      if (n % 30 === 29 || n === pointer - 1) {
        // totals = finished legs + current leg so far
        totals.a = (leg === 1 ? log.legs[0].score[0] : 0) + legScore.a;
        totals.b = (leg === 1 ? log.legs[0].score[1] : 0) + legScore.b;
      }
    }
    if (pointer === 0) { totals.a = 0; totals.b = 0; }
    return { totals, legScore, capacity, leg: pointer === 0 ? 0 : Math.floor((pointer - 1) / 30) };
  }

  render() {
    const log = this.log;
    if (!log) return;
    const p = this.prefix;
    const st = this.stateAt(this.pointer);
    const finished = this.pointer >= 60;
    const resultText = log.winner === 'draw'
      ? `Draw ${log.totals.a} – ${log.totals.b}`
      : `${log.winner === 'a' ? log.botA.name : log.botB.name} wins ${log.totals.a} – ${log.totals.b}`;
    $(`${p}-banner`).innerHTML =
      `<span><span class="k">Seed</span> <span class="v">${esc(log.seed)}</span></span>` +
      `<span><span class="k">Log hash</span> <span class="v">${esc(log.hash)}</span></span>` +
      `<span class="result">${finished || this.showFinalResult ? esc(resultText) : 'Duel in progress…'}</span>`;

    const fighter = (side, bot, seatNote) => `
      <div class="fighter ${side}">
        <div class="seat">${seatNote}</div>
        <div class="name">${esc(bot.name)}</div>
        <div class="score">${st.totals[side]}</div>
        <div class="sub">total points · leg ${st.leg + 1} score ${st.legScore[side]}</div>
        <div class="capbar"><i style="width:${(st.capacity[side] / START_CAPACITY) * 100}%"></i></div>
        <div class="sub">capacity ${st.capacity[side]} / ${START_CAPACITY}</div>
      </div>`;
    const seatA = st.leg === 0 ? 'Bot A · seat 0 (tie priority)' : 'Bot A · seat 1';
    const seatB = st.leg === 0 ? 'Bot B · seat 1' : 'Bot B · seat 0 (tie priority)';
    $(`${p}-fighters`).innerHTML =
      fighter('a', log.botA, seatA) + '<div class="vs-badge">VS</div>' + fighter('b', log.botB, seatB);

    $(`${p}-spotlight`).innerHTML = this.spotlightHtml();
    $(`${p}-scrub`).value = this.pointer;
    $(`${p}-progress`).textContent = this.pointer === 0
      ? 'order 0 / 60'
      : `leg ${st.leg + 1} · order ${(this.pointer - 1) % 30 + 1} / 30 · ${this.pointer} / 60`;
    $(`${p}-play`).textContent = this.timer ? '❚❚ Pause' : (finished ? '↺ Replay duel' : '▶ Play');
    $(`${p}-back`).disabled = this.pointer === 0;
    $(`${p}-step`).disabled = finished;
    if (p === 'arena') renderArenaLedger(this);
    if (p === 'replay') renderReplayLedger(this);
    const why = $('replay-why');
    if (p === 'replay' && why) {
      const ev = this.currentEvent();
      why.innerHTML = ev
        ? `<b>Why:</b> ${esc(ev.explanation)}`
        : '<b>Why:</b> step forward to reveal the first sealed bids.';
    }
  }

  currentEvent() {
    if (!this.log || this.pointer === 0) return null;
    const n = this.pointer - 1;
    return this.log.legs[Math.floor(n / 30)].events[n % 30];
  }

  spotlightHtml() {
    const log = this.log;
    const ev = this.currentEvent();
    if (!ev) {
      const o = log.orders[0];
      return `<div class="order-head">
          <span class="order-title">Leg 1 · Order 1 of 30</span>
          <span class="fact">size <b>${o.size}</b> capacity</span>
          <span class="fact">ceiling <b>${o.ceiling}</b> pts</span>
          <span class="fact">cost <b>${o.size * 3}</b> pts</span>
        </div>
        <div class="bid-row">
          <div class="bid-card"><div class="who">${esc(log.botA.name)} · sealed bid</div><div class="bid">?</div>
            <div class="note">hidden until both bots have bid</div></div>
          <div class="bid-card"><div class="who">${esc(log.botB.name)} · sealed bid</div><div class="bid">?</div>
            <div class="note">press Play or Step to reveal</div></div>
        </div>`;
    }
    const seatBot = ev.leg === 0 ? [log.botA, log.botB] : [log.botB, log.botA];
    const card = (seat) => {
      const bid = ev.bids[seat];
      const won = ev.winnerSeat === seat;
      const cls = won ? 'winner' : (!ev.valid[seat] && bid !== null ? 'invalid' : '');
      const note = bid === null ? 'passed'
        : !ev.valid[seat] ? `invalid — ${ev.reasons[seat]}`
        : won ? `wins · profit +${ev.profit} · capacity left ${ev.capacityAfter[seat]}`
        : `valid, but not the lowest · capacity left ${ev.capacityAfter[seat]}`;
      return `<div class="bid-card ${cls}">
        <div class="who">${esc(seatBot[seat].name)} · seat ${seat}${seat === 0 ? ' (tie priority)' : ''}</div>
        <div class="bid">${bid === null ? 'pass' : bid}</div>
        <div class="note">${esc(note)}</div></div>`;
    };
    return `<div class="order-head">
        <span class="order-title">Leg ${ev.leg + 1} · Order ${ev.orderIndex + 1} of 30</span>
        <span class="fact">size <b>${ev.size}</b> capacity</span>
        <span class="fact">ceiling <b>${ev.ceiling}</b> pts</span>
        <span class="fact">cost <b>${ev.cost}</b> pts</span>
        <span class="fact">${ev.ceiling > ev.cost
          ? `valid bids <b>${ev.cost + 1}–${ev.ceiling}</b>`
          : '<b>no valid bid exists</b> (ceiling at or below cost)'}</span>
      </div>
      <div class="bid-row">${card(0)}${card(1)}</div>
      <p class="explain">${esc(ev.explanation)}</p>`;
  }
}

// ------------------------------------------------------------------- ledgers

function ledgerRows(view, leg, withLegColumn) {
  const log = view.log;
  return log.legs[leg].events.map((ev) => {
    const n = leg * 30 + ev.orderIndex + 1;
    const cls = n === view.pointer ? 'current' : n > view.pointer ? 'future' : '';
    const seatBot = leg === 0 ? [log.botA, log.botB] : [log.botB, log.botA];
    const bidCell = (seat) => ev.bids[seat] === null ? 'pass'
      : ev.valid[seat] ? String(ev.bids[seat]) : `${ev.bids[seat]}✗`;
    const winner = ev.winnerSeat === null
      ? '<td class="none">unfilled</td>'
      : `<td class="${(leg === 0) === (ev.winnerSeat === 0) ? 'win-a' : 'win-b'}">${esc(seatBot[ev.winnerSeat].name)} +${ev.profit}</td>`;
    return `<tr class="clickable ${cls}" data-pointer="${n}">
      ${withLegColumn ? `<td>L${leg + 1}</td>` : ''}
      <td>#${ev.orderIndex + 1}</td><td>${ev.size}</td><td>${ev.ceiling}</td>
      ${withLegColumn ? '' : `<td>${ev.cost}</td>`}
      <td>${bidCell(0)}</td><td>${bidCell(1)}</td>${winner}
      <td>${ev.scoreAfter[0]}–${ev.scoreAfter[1]}</td></tr>`;
  }).join('');
}

// Arena ledger is one leg, so its bid columns carry bot names. The replay log
// spans both legs where seats swap, so its bid columns are labelled by seat.
const ledgerHead = (log, leg, withLegColumn) => `<thead><tr>
  ${withLegColumn ? '<th>Leg</th>' : ''}<th>Order</th><th>Size</th><th>Ceil</th>
  ${withLegColumn ? '' : '<th>Cost</th>'}
  <th>${withLegColumn ? 'Seat0' : esc((leg === 0 ? log.botA : log.botB).name)}</th>
  <th>${withLegColumn ? 'Seat1' : esc((leg === 0 ? log.botB : log.botA).name)}</th>
  <th>Winner</th><th>Score</th></tr></thead>`;

/** Keep the current row visible inside its scroll box without scrolling the page. */
function scrollLedgerToCurrent(table) {
  const current = table.querySelector('tr.current');
  const box = table.closest('.ledger-scroll');
  if (!current || !box) return;
  const delta = current.getBoundingClientRect().top - box.getBoundingClientRect().top;
  box.scrollTop = Math.max(0, box.scrollTop + delta - box.clientHeight / 2);
}

function bindLedgerClicks(table, view) {
  table.querySelectorAll('tr[data-pointer]').forEach((row) => {
    row.addEventListener('click', () => view.seek(Number(row.dataset.pointer)));
  });
}

function renderArenaLedger(view) {
  const leg = view.legShown;
  const table = $('arena-ledger');
  table.innerHTML = ledgerHead(view.log, leg, false) + `<tbody>${ledgerRows(view, leg, false)}</tbody>`;
  bindLedgerClicks(table, view);
  document.querySelectorAll('#screen-arena .leg-toggle button').forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.dataset.leg) === leg);
  });
  scrollLedgerToCurrent(table);
}

function renderReplayLedger(view) {
  const table = $('replay-ledger');
  table.innerHTML = ledgerHead(view.log, 0, true) +
    `<tbody>${ledgerRows(view, 0, true)}${ledgerRows(view, 1, true)}</tbody>`;
  bindLedgerClicks(table, view);
  scrollLedgerToCurrent(table);
}

// -------------------------------------------------------------------- screens

const arenaView = new DuelView('arena', { showFinalResult: false });
const replayView = new DuelView('replay', { showFinalResult: true });

const customParams = { ...PRESETS.Balanced };
const customBot = () => makeParametricBot('custom', 'MyBot', customParams);

function fillBotSelect(select, { includeCustom }) {
  const opts = BUILTIN_BOTS.map((b) => `<option value="${b.id}">${esc(b.name)} — ${esc(b.blurb)}</option>`);
  if (includeCustom) opts.push('<option value="custom">MyBot — your tuned parameters below</option>');
  select.innerHTML = opts.join('');
}
fillBotSelect($('arena-a'), { includeCustom: true });
fillBotSelect($('arena-b'), { includeCustom: true });
fillBotSelect($('replay-a'), { includeCustom: false });
fillBotSelect($('replay-b'), { includeCustom: false });
$('arena-a').value = params.get('a') || 'sprint';
$('arena-b').value = params.get('b') || 'taktik';
$('replay-a').value = params.get('a') || 'sprint';
$('replay-b').value = params.get('b') || 'taktik';
if (params.get('seed')) {
  $('arena-seed').value = params.get('seed');
  $('replay-seed').value = params.get('seed');
}

const resolveBot = (value) => (value === 'custom' ? customBot() : botById(value));

function refreshCustomCard() {
  const needed = $('arena-a').value === 'custom' || $('arena-b').value === 'custom';
  const host = $('arena-custom');
  if (!needed) { host.innerHTML = ''; return; }
  if (!host.firstChild) {
    host.innerHTML = paramCardHtml('MyBot parameters (applies to the next duel)', 'x');
    wireParamCard(host, customParams, () => startArenaDuel(arenaView.pointer));
  }
}

function startArenaDuel(pointer = 0) {
  refreshCustomCard();
  const log = playDuel(resolveBot($('arena-a').value), resolveBot($('arena-b').value),
    $('arena-seed').value.trim() || 'arena-7');
  arenaView.load(log, pointer);
}
$('arena-new').addEventListener('click', () => startArenaDuel(0));
$('arena-a').addEventListener('change', () => startArenaDuel(0));
$('arena-b').addEventListener('change', () => startArenaDuel(0));
$('arena-seed').addEventListener('change', () => startArenaDuel(0));
$('arena-random-seed').addEventListener('click', () => {
  $('arena-seed').value = `duel-${Math.floor(Math.random() * 90000 + 10000)}`;
  startArenaDuel(0);
});
document.querySelectorAll('#screen-arena .leg-toggle button').forEach((btn) => {
  btn.addEventListener('click', () => {
    arenaView.legShown = Number(btn.dataset.leg);
    renderArenaLedger(arenaView);
  });
});

function openReplay(log, pointer = 0) {
  replayView.load(log, pointer);
}
function startReplayFromControls(pointer = 0) {
  const log = playDuel(botById($('replay-a').value), botById($('replay-b').value),
    $('replay-seed').value.trim() || 'arena-7');
  openReplay(log, pointer);
}
$('replay-open').addEventListener('click', () => startReplayFromControls(0));

// --------------------------------------------------------------- leaderboard

function runLeague() {
  const { rows, duels } = runLeaderboard($('league-seed').value.trim() || 'league-1');
  $('league-table').innerHTML = `<thead><tr>
      <th>#</th><th>Bot</th><th>Played</th><th>W</th><th>D</th><th>L</th>
      <th>League pts</th><th>Avg score / duel</th></tr></thead>
    <tbody>${rows.map((r, i) => `<tr>
      <td class="rank medal-${i + 1}">${i + 1}</td>
      <td class="bot-name">${esc(r.name)}</td>
      <td>${r.played}</td><td>${r.wins}</td><td>${r.draws}</td><td>${r.losses}</td>
      <td><b>${r.points}</b></td><td>${r.avgScore.toFixed(1)}</td></tr>`).join('')}</tbody>`;
  $('league-duels').innerHTML = duels.map((log, i) => `
    <button class="duel-card" data-duel="${i}">
      <div class="pair">${esc(log.botA.name)} vs ${esc(log.botB.name)}</div>
      <div class="outcome">${log.winner === 'draw' ? `Draw ${log.totals.a} – ${log.totals.b}`
        : `${esc(log.winner === 'a' ? log.botA.name : log.botB.name)} wins ${log.totals.a} – ${log.totals.b}`}</div>
      <div class="meta">seed ${esc(log.seed)} · hash ${esc(log.hash)} · open in Replay →</div>
    </button>`).join('');
  $('league-duels').querySelectorAll('button[data-duel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const log = duels[Number(btn.dataset.duel)];
      $('replay-a').value = log.botA.id;
      $('replay-b').value = log.botB.id;
      $('replay-seed').value = log.seed;
      openReplay(log, 0);
      showScreen('replay');
    });
  });
}
$('league-run').addEventListener('click', runLeague);

// ------------------------------------------------------------------ compare

const paramsX = { marginShare: 0.5, minProfit: 2, reserve: 0, maxSize: 5 };
const paramsY = { marginShare: 0.58, minProfit: 3, reserve: 2, maxSize: 5 };
$('compare-x').outerHTML = paramCardHtml('Version X — current bot', 'x').replace(
  'class="version-card x"', 'class="version-card x" id="compare-x"');
$('compare-y').outerHTML = paramCardHtml('Version Y — candidate', 'y').replace(
  'class="version-card y"', 'class="version-card y" id="compare-y"');
wireParamCard($('compare-x'), paramsX, () => {});
wireParamCard($('compare-y'), paramsY, () => {});

function runCompare() {
  const botX = makeParametricBot('mybot-x', 'MyBot X', paramsX);
  const botY = makeParametricBot('mybot-y', 'MyBot Y', paramsY);
  const opponents = ['sprint', 'marge', 'taktik'].map(botById);
  const seeds = $('compare-seeds').value.split(',').map((s) => s.trim()).filter(Boolean);
  const result = compareVersions(botX, botY, opponents, seeds.length ? seeds : ['cmp-1']);
  const diffCls = result.diff > 0 ? 'pos' : result.diff < 0 ? 'neg' : '';
  const diffText = result.diff > 0 ? `Y scores +${result.diff} more than X`
    : result.diff < 0 ? `Y scores ${result.diff} fewer than X` : 'X and Y score the same';
  $('compare-results').innerHTML = `
    <div class="diff-banner">
      <span>MyBot X total <span class="big">${result.totalX}</span>
        (${result.recordX.wins}W ${result.recordX.draws}D)</span>
      <span>MyBot Y total <span class="big">${result.totalY}</span>
        (${result.recordY.wins}W ${result.recordY.draws}D)</span>
      <span class="${diffCls}"><b>${diffText}</b> over ${seeds.length * 3} duels
        vs Sprint / Marge / Taktik on seeds ${esc(result.seeds.join(', '))}</span>
    </div>
    <table class="data-table"><thead><tr><th>Opponent</th><th>X scored</th><th>opp vs X</th>
      <th>Y scored</th><th>opp vs Y</th><th>Y − X</th></tr></thead>
      <tbody>${result.perOpponent.map((r) => `<tr>
        <td class="bot-name">${esc(r.opponent)}</td><td>${r.scoreX}</td><td>${r.oppScoreX}</td>
        <td>${r.scoreY}</td><td>${r.oppScoreY}</td>
        <td class="${r.diff > 0 ? 'pos' : r.diff < 0 ? 'neg' : ''}"><b>${r.diff > 0 ? '+' : ''}${r.diff}</b></td>
      </tr>`).join('')}</tbody></table>
    <h3>Orders where the result changed (${result.changedOrders.length})</h3>
    <p class="rules-line">Same opponent, same seed, same leg and order — only the bot version differs.</p>
    <div class="changed-scroll"><table>
      <thead><tr><th>Opponent</th><th>Seed</th><th>Leg</th><th>Order</th><th>Size</th><th>Ceil</th>
      <th>X bid</th><th>X outcome</th><th>Y bid</th><th>Y outcome</th></tr></thead>
      <tbody>${result.changedOrders.map((c) => `<tr>
        <td>${esc(c.opponent)}</td><td>${esc(c.seed)}</td><td>${c.leg}</td><td>#${c.orderIndex + 1}</td>
        <td>${c.size}</td><td>${c.ceiling}</td>
        <td>${c.bidX === null ? 'pass' : c.bidX}</td><td>${esc(c.outcomeX)}</td>
        <td>${c.bidY === null ? 'pass' : c.bidY}</td><td>${esc(c.outcomeY)}</td></tr>`).join('')}
      </tbody></table></div>`;
}
$('compare-run').addEventListener('click', runCompare);

// ---------------------------------------------------------------- developer

$('dev-bots').innerHTML = BUILTIN_BOTS.map((b) =>
  `<li><b>${esc(b.name)}</b> (<code>${esc(b.id)}</code>) — ${esc(b.blurb)}</li>`).join('');

function setDevStatus(text, cls) {
  const el = $('dev-status');
  el.textContent = text;
  el.className = `status-line ${cls || ''}`;
}
$('dev-export').addEventListener('click', () => {
  $('dev-json').value = exportDuelLogJson(arenaView.log);
  setDevStatus(`Exported seed ${arenaView.log.seed}, hash ${arenaView.log.hash}.`, 'ok');
});
$('dev-download').addEventListener('click', () => {
  const blob = new Blob([exportDuelLogJson(arenaView.log)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `botarena-${arenaView.log.seed}-${arenaView.log.hash}.json`;
  a.click();
  URL.revokeObjectURL(url);
});
$('dev-import').addEventListener('click', () => {
  try {
    const log = importDuelLogJson($('dev-json').value);
    openReplay(log, 0);
    setDevStatus(`Imported seed ${log.seed}, hash verified. Opening Replay…`, 'ok');
    showScreen('replay');
  } catch (err) {
    setDevStatus(`Import rejected: ${err.message}`, 'err');
  }
});

// --------------------------------------------------------------------- tabs

function showScreen(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.screen === name));
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('is-active', s.id === `screen-${name}`));
  if (name !== 'arena') arenaView.stop();
  if (name !== 'replay') replayView.stop();
  // Re-render the newly shown duel so its ledger scrolls to the current order
  // (scroll positions cannot be measured while a screen is display:none).
  if (name === 'arena') arenaView.render();
  if (name === 'replay') replayView.render();
}
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => showScreen(tab.dataset.screen));
});

// --------------------------------------------------------------------- init
// URL parameters pick a deterministic scene (used for screenshots):
// ?screen=arena|replay|leaderboard|compare|developer&seed=..&a=sprint&b=taktik&step=17

const startStep = Math.max(0, Math.min(60, Number(params.get('step') || 0)));
startArenaDuel(startStep);
startReplayFromControls(startStep);
runLeague();
runCompare();
showScreen(params.get('screen') || 'arena');
