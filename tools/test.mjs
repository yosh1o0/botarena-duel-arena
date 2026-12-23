// Headless checks of the duel engine: rules fidelity, determinism, export/import.
// Run: node tools/test.mjs
import assert from 'node:assert/strict';
import {
  BUILTIN_BOTS, botById, makeParametricBot, generateOrders, judgeBid, playDuel,
  runLeaderboard, compareVersions, exportDuelLogJson, importDuelLogJson,
  ORDERS_PER_DUEL, START_CAPACITY,
} from '../game/src/engine.js';

// Orders: exactly 30, size 1-5, ceiling 8-28, deterministic per seed.
for (const seed of ['arena-7', 'x', 'league-1:sprint-vs-marge', 42]) {
  const orders = generateOrders(seed);
  assert.equal(orders.length, ORDERS_PER_DUEL);
  for (const o of orders) {
    assert.ok(o.size >= 1 && o.size <= 5, `size ${o.size}`);
    assert.ok(o.ceiling >= 8 && o.ceiling <= 28, `ceiling ${o.ceiling}`);
  }
  assert.deepEqual(generateOrders(seed), orders, 'same seed, same orders');
}
assert.notDeepEqual(generateOrders('a'), generateOrders('b'));

// Bid judging: above cost, at most ceiling, integer, enough capacity.
const order = { index: 0, size: 3, ceiling: 20 }; // cost 9
assert.equal(judgeBid(9, order, 24).valid, false, 'bid == cost is invalid');
assert.equal(judgeBid(10, order, 24).valid, true);
assert.equal(judgeBid(20, order, 24).valid, true, 'bid == ceiling is valid');
assert.equal(judgeBid(21, order, 24).valid, false, 'above ceiling invalid');
assert.equal(judgeBid(10.5, order, 24).valid, false, 'non-integer invalid');
assert.equal(judgeBid(10, order, 2).valid, false, 'not enough capacity');
assert.equal(judgeBid(null, order, 24).valid, false, 'pass is not a bid');

// A full duel: two legs, seats swapped, capacity reset, accounting consistent.
for (const [a, b] of [['sprint', 'taktik'], ['marge', 'zufall'], ['zufall', 'zufall'], ['taktik', 'marge']]) {
  const log = playDuel(botById(a), botById(b), 'arena-7');
  assert.equal(log.legs.length, 2);
  assert.deepEqual(log.legs[0].seatBotIds, [a, b]);
  assert.deepEqual(log.legs[1].seatBotIds, [b, a], 'seats swapped in leg 2');
  for (const leg of log.legs) {
    assert.equal(leg.events.length, 30);
    const cap = [START_CAPACITY, START_CAPACITY];
    const score = [0, 0];
    for (const ev of leg.events) {
      assert.equal(ev.cost, ev.size * 3);
      ev.bids.forEach((bid, seat) => {
        if (ev.valid[seat]) {
          assert.ok(bid > ev.cost && bid <= ev.ceiling, 'valid bid inside (cost, ceiling]');
          assert.ok(cap[seat] >= ev.size, 'valid bid had capacity');
        }
      });
      if (ev.winnerSeat === null) {
        assert.ok(!ev.valid[0] && !ev.valid[1], 'unfilled only when no valid bid');
        assert.equal(ev.profit, 0);
      } else {
        const w = ev.winnerSeat;
        assert.ok(ev.valid[w]);
        if (ev.valid[1 - w]) assert.ok(ev.bids[w] <= ev.bids[1 - w], 'lowest valid bid wins');
        if (ev.valid[1 - w] && ev.bids[0] === ev.bids[1]) assert.equal(w, 0, 'seat 0 wins ties');
        assert.equal(ev.profit, ev.bids[w] - ev.cost, 'profit = bid - cost');
        cap[w] -= ev.size;
        score[w] += ev.profit;
      }
      assert.deepEqual(ev.capacityAfter, cap, 'capacity accounting');
      assert.deepEqual(ev.scoreAfter, score, 'score accounting');
      assert.ok(cap[0] >= 0 && cap[1] >= 0, 'capacity never negative');
    }
    assert.deepEqual(leg.score, score);
  }
  assert.equal(log.totals.a, log.legs[0].score[0] + log.legs[1].score[1]);
  assert.equal(log.totals.b, log.legs[0].score[1] + log.legs[1].score[0]);
  assert.equal(log.winner, log.totals.a === log.totals.b ? 'draw' : log.totals.a > log.totals.b ? 'a' : 'b');
  // Determinism: same seed + bots -> identical log and hash.
  const again = playDuel(botById(a), botById(b), 'arena-7');
  assert.equal(exportDuelLogJson(again), exportDuelLogJson(log));
  assert.equal(again.hash, log.hash);
  assert.match(log.hash, /^[0-9a-f]{12}$/);
}

// A bot that always bids illegally never wins; an order nobody can take is unfilled.
const cheat = { id: 'cheat', name: 'Cheat', bid: () => 1 };
const passer = { id: 'passer', name: 'Passer', bid: () => null };
const cheatLog = playDuel(cheat, passer, 'arena-7');
assert.equal(cheatLog.totals.a, 0);
assert.equal(cheatLog.winner, 'draw');
assert.ok(cheatLog.legs[0].events.every((ev) => ev.winnerSeat === null));

// Leaderboard: 4 bots, 12 duels, each bot plays 6, points add up.
const league = runLeaderboard('league-1');
assert.equal(league.rows.length, BUILTIN_BOTS.length);
assert.equal(league.duels.length, 12);
for (const row of league.rows) {
  assert.equal(row.played, 6);
  assert.equal(row.wins + row.draws + row.losses, 6);
  assert.equal(row.points, row.wins * 3 + row.draws);
  assert.ok(row.avgScore > 0);
}
const totalPoints = league.rows.reduce((s, r) => s + r.points, 0);
const decisive = league.duels.filter((d) => d.winner !== 'draw').length;
assert.equal(totalPoints, decisive * 3 + (12 - decisive) * 2);

// Version comparison: identical versions change nothing; tuned Y differs somewhere.
const x = makeParametricBot('mybot-x', 'MyBot X', { marginShare: 0.35, minProfit: 2, reserve: 0, maxSize: 5 });
const y = makeParametricBot('mybot-y', 'MyBot Y', { marginShare: 0.62, minProfit: 3, reserve: 4, maxSize: 4 });
const opponents = ['sprint', 'marge', 'taktik'].map(botById);
const same = compareVersions(x, makeParametricBot('mybot-x', 'MyBot X', { ...x.params }), opponents, ['cmp-1']);
assert.equal(same.diff, 0);
assert.equal(same.changedOrders.length, 0, 'identical versions: no changed orders');
const cmp = compareVersions(x, y, opponents, ['cmp-1', 'cmp-2', 'cmp-3']);
assert.equal(cmp.perOpponent.length, 3);
assert.equal(cmp.diff, cmp.totalY - cmp.totalX);
assert.ok(cmp.changedOrders.length > 0, 'different versions change some orders');
for (const c of cmp.changedOrders) assert.notEqual(c.outcomeX, c.outcomeY);

// Export/import round-trip, and tampering is rejected by the hash check.
const log = playDuel(botById('sprint'), botById('taktik'), 'arena-7');
const imported = importDuelLogJson(exportDuelLogJson(log));
assert.deepEqual(imported, log);
const tampered = JSON.parse(exportDuelLogJson(log));
tampered.totals.a += 100;
assert.throws(() => importDuelLogJson(JSON.stringify(tampered)), /Hash mismatch/);
assert.throws(() => importDuelLogJson('{"nope":1}'), /botarena-duel/);
assert.throws(() => importDuelLogJson('not json'), /Not valid JSON/);

console.log('all engine checks passed');
console.log('sample duel sprint vs taktik seed arena-7:', log.totals, 'winner', log.winner, 'hash', log.hash);
console.log('league:', league.rows.map((r) => `${r.name} ${r.points}pts avg ${r.avgScore.toFixed(1)}`).join(' | '));
console.log(`compare X=${cmp.totalX} Y=${cmp.totalY} diff=${cmp.diff} changedOrders=${cmp.changedOrders.length}`);
