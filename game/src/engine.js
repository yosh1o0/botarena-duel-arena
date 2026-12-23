// BotArena duel engine: sealed-bid delivery orders, exactly as the brief states.
// 30 orders (size 1-5, price ceiling 8-28), each bot starts a leg with 24 capacity,
// cost is 3 points per capacity unit, a valid bid is an integer above cost and not
// above the ceiling with enough capacity left, the lowest valid bid wins, seat 0
// has priority on equal bids, the winner spends the capacity and earns bid - cost.
// The same order sequence is played twice with seats swapped; higher total wins.

export const ORDERS_PER_DUEL = 30;
export const START_CAPACITY = 24;
export const COST_PER_UNIT = 3;
export const TIE_PRIORITY_SEAT = 0;

// ---------------------------------------------------------------- seeded RNG

/** Hash any seed text/number to a uint32 (FNV-1a), so seeds can be words too. */
export function hashSeed(seed) {
  const text = String(seed);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: small deterministic PRNG. Same seed, same stream, everywhere. */
export function seededRng(seed) {
  let a = hashSeed(seed);
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const intIn = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

/** The 30 delivery orders of a seed: size 1-5 capacity, ceiling 8-28 points. */
export function generateOrders(seed) {
  const rng = seededRng(`orders:${seed}`);
  return Array.from({ length: ORDERS_PER_DUEL }, (_, i) => ({
    index: i,
    size: intIn(rng, 1, 5),
    ceiling: intIn(rng, 8, 28),
  }));
}

// ------------------------------------------------------------------- the bots
// Bot interface: a bot is { id, name, blurb, bid(state) } where bid returns an
// integer bid or null to pass. state is everything the bot may see:
//   { orderIndex, ordersLeft, size, ceiling, cost, capacityLeft, score, seat, rng }
// rng is a seeded stream private to this bot in this leg, so a bot that uses it
// (Zufall-fix) is still fully deterministic for a given seed and pairing.

const clampBid = (bid, state) => {
  if (state.capacityLeft < state.size) return null;
  const lowest = state.cost + 1; // a bid must be strictly above cost
  if (state.ceiling < lowest) return null; // no valid bid exists on this order
  return Math.max(lowest, Math.min(state.ceiling, Math.round(bid)));
};

export const BUILTIN_BOTS = [
  {
    id: 'sprint',
    name: 'Sprint',
    blurb: 'Bids just above cost to win volume; burns capacity early.',
    bid(state) {
      // Cost + 1, or cost + 2 on small orders where capacity is cheap to spend.
      return clampBid(state.cost + (state.size <= 2 ? 2 : 1), state);
    },
  },
  {
    id: 'marge',
    name: 'Marge',
    blurb: 'Bids for margin: asks most of the ceiling, passes on thin orders.',
    bid(state) {
      const ask = Math.round(state.ceiling * 0.82);
      if (ask - state.cost < 4) return null; // not enough margin to bother
      return clampBid(ask, state);
    },
  },
  {
    id: 'taktik',
    name: 'Taktik',
    blurb: 'Adapts to capacity left vs orders left: patient early, hungry late.',
    bid(state) {
      const pressure = state.capacityLeft / Math.max(1, state.ordersLeft); // capacity per remaining order
      // Plenty of capacity per order -> bid low to convert it; scarce -> charge more.
      const share = pressure >= 1.6 ? 0.45 : pressure >= 1.0 ? 0.62 : pressure >= 0.6 ? 0.78 : 0.92;
      const ask = state.cost + Math.max(1, Math.round((state.ceiling - state.cost) * share));
      if (state.ordersLeft > 6 && ask - state.cost < 2 && pressure < 1) return null;
      return clampBid(ask, state);
    },
  },
  {
    id: 'zufall',
    name: 'Zufall-fix',
    blurb: 'Seeded pseudo-random bids between cost+1 and the ceiling.',
    bid(state) {
      if (state.capacityLeft < state.size || state.ceiling <= state.cost) return null;
      if (state.rng() < 0.12) return null; // sometimes sits an order out
      return intIn(state.rng, state.cost + 1, state.ceiling);
    },
  },
];

export const botById = (id) => BUILTIN_BOTS.find((b) => b.id === id) || BUILTIN_BOTS[0];

/**
 * A parametric "my bot" version, for editing and version comparison.
 * params: marginShare (0..1 of the headroom above cost to ask for),
 * minProfit (pass below this profit), reserve (keep this much capacity back
 * until the last orders), maxSize (never take orders bigger than this).
 */
export function makeParametricBot(id, name, params) {
  const p = { marginShare: 0.55, minProfit: 2, reserve: 0, maxSize: 5, ...params };
  return {
    id,
    name,
    params: p,
    blurb: `Custom: asks ${Math.round(p.marginShare * 100)}% of headroom, min profit ${p.minProfit}, reserve ${p.reserve}, max size ${p.maxSize}.`,
    bid(state) {
      if (state.size > p.maxSize) return null;
      if (state.ordersLeft > 5 && state.capacityLeft - state.size < p.reserve) return null;
      const ask = state.cost + Math.max(1, Math.round((state.ceiling - state.cost) * p.marginShare));
      if (ask - state.cost < p.minProfit) return null;
      return clampBid(ask, state);
    },
  };
}

// ------------------------------------------------------------------ duel core

/** Why a bid counts or not. Returns { valid, reason } with a human explanation. */
export function judgeBid(bid, order, capacityLeft) {
  const cost = order.size * COST_PER_UNIT;
  if (bid === null || bid === undefined) return { valid: false, reason: 'passed' };
  if (!Number.isInteger(bid)) return { valid: false, reason: `bid ${bid} is not an integer` };
  if (capacityLeft < order.size) return { valid: false, reason: `needs ${order.size} capacity, only ${capacityLeft} left` };
  if (bid <= cost) return { valid: false, reason: `bid ${bid} is not above cost ${cost}` };
  if (bid > order.ceiling) return { valid: false, reason: `bid ${bid} is above ceiling ${order.ceiling}` };
  return { valid: true, reason: 'valid' };
}

/**
 * One leg: both bots start again with 24 capacity and bid on the same 30 orders.
 * seatBots[0] sits in seat 0 (tie priority), seatBots[1] in seat 1.
 */
export function playLeg(orders, seatBots, seed, legIndex) {
  const capacity = [START_CAPACITY, START_CAPACITY];
  const score = [0, 0];
  const rngs = seatBots.map((bot, seat) => seededRng(`bot:${seed}:${legIndex}:${seat}:${bot.id}`));
  const events = orders.map((order, i) => {
    const cost = order.size * COST_PER_UNIT;
    const bids = seatBots.map((bot, seat) => {
      const state = {
        orderIndex: i,
        ordersLeft: orders.length - i,
        size: order.size,
        ceiling: order.ceiling,
        cost,
        capacityLeft: capacity[seat],
        score: score[seat],
        seat,
        rng: rngs[seat],
      };
      let bid = null;
      try { bid = bot.bid(state); } catch { bid = null; }
      return bid === undefined ? null : bid;
    });
    const judged = bids.map((bid, seat) => judgeBid(bid, order, capacity[seat]));
    let winnerSeat = null;
    for (let seat = 0; seat < 2; seat++) {
      if (!judged[seat].valid) continue;
      if (winnerSeat === null || bids[seat] < bids[winnerSeat]) winnerSeat = seat;
      // equal bids: the earlier seat keeps it, and seat 0 is checked first,
      // so seat 0 (TIE_PRIORITY_SEAT) wins every tie. Fixed and shown in the UI.
    }
    let profit = 0;
    if (winnerSeat !== null) {
      profit = bids[winnerSeat] - cost;
      capacity[winnerSeat] -= order.size;
      score[winnerSeat] += profit;
    }
    const explanation = explainOrder(order, seatBots, bids, judged, winnerSeat, profit);
    return {
      leg: legIndex,
      orderIndex: i,
      size: order.size,
      ceiling: order.ceiling,
      cost,
      bids,
      valid: judged.map((j) => j.valid),
      reasons: judged.map((j) => j.reason),
      winnerSeat,
      winnerBotId: winnerSeat === null ? null : seatBots[winnerSeat].id,
      profit,
      capacityAfter: [...capacity],
      scoreAfter: [...score],
      explanation,
    };
  });
  return { leg: legIndex, seatBotIds: seatBots.map((b) => b.id), events, score: [...score], capacityLeft: [...capacity] };
}

function explainOrder(order, seatBots, bids, judged, winnerSeat, profit) {
  const name = (seat) => seatBots[seat].name;
  if (winnerSeat === null) {
    const why = bids.map((b, s) => `${name(s)} ${b === null ? 'passed' : `bid ${b} (${judged[s].reason})`}`).join(', ');
    return `Nobody takes it: ${why}. The order goes unfilled.`;
  }
  const loser = 1 - winnerSeat;
  let how;
  if (!judged[loser].valid) {
    how = bids[loser] === null ? `${name(loser)} passed` : `${name(loser)}'s bid ${bids[loser]} was invalid (${judged[loser].reason})`;
  } else if (bids[loser] === bids[winnerSeat]) {
    how = `both bid ${bids[winnerSeat]}, so seat ${TIE_PRIORITY_SEAT} priority decides`;
  } else {
    how = `${name(winnerSeat)} underbid ${name(loser)} ${bids[winnerSeat]} vs ${bids[loser]}`;
  }
  return `${name(winnerSeat)} wins at ${bids[winnerSeat]} (cost ${order.size * COST_PER_UNIT}, profit +${profit}); ${how}.`;
}

/**
 * A full duel: the seed's 30 orders played twice, seats swapped, capacity reset.
 * Returns the complete duel log (the exportable, hashable record).
 */
export function playDuel(botA, botB, seed) {
  const orders = generateOrders(seed);
  const leg1 = playLeg(orders, [botA, botB], seed, 0);
  const leg2 = playLeg(orders, [botB, botA], seed, 1);
  const totals = {
    [botA.id]: leg1.score[0] + leg2.score[1],
    [botB.id]: leg1.score[1] + leg2.score[0],
  };
  // Same bot on both sides: totals collapse to one key, so keep seat totals too.
  const totalA = leg1.score[0] + leg2.score[1];
  const totalB = leg1.score[1] + leg2.score[0];
  const log = {
    format: 'botarena-duel/v1',
    seed: String(seed),
    botA: { id: botA.id, name: botA.name },
    botB: { id: botB.id, name: botB.name },
    tiePrioritySeat: TIE_PRIORITY_SEAT,
    orders,
    legs: [leg1, leg2],
    totals: { a: totalA, b: totalB },
    winner: totalA === totalB ? 'draw' : totalA > totalB ? 'a' : 'b',
  };
  log.hash = duelLogHash(log);
  return log;
}

/** Short hash of the canonical duel log (cyrb53, 12 hex chars). Shown on replay. */
export function duelLogHash(log) {
  const { hash, ...rest } = log;
  const text = canonicalJson(rest);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0').slice(0, 4);
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

// ------------------------------------------------- leaderboard and comparison

/**
 * Round-robin of all built-in bots: every pair meets in both seat orders
 * (two duels, distinct seeds), 3 league points per win, 1 per draw.
 */
export function runLeaderboard(baseSeed = 'league-1') {
  const table = new Map(BUILTIN_BOTS.map((b) => [b.id, {
    id: b.id, name: b.name, played: 0, wins: 0, draws: 0, losses: 0, points: 0, scoreFor: 0,
  }]));
  const duels = [];
  for (let i = 0; i < BUILTIN_BOTS.length; i++) {
    for (let j = i + 1; j < BUILTIN_BOTS.length; j++) {
      for (const swap of [false, true]) {
        const a = swap ? BUILTIN_BOTS[j] : BUILTIN_BOTS[i];
        const b = swap ? BUILTIN_BOTS[i] : BUILTIN_BOTS[j];
        const log = playDuel(a, b, `${baseSeed}:${a.id}-vs-${b.id}`);
        duels.push(log);
        const rowA = table.get(a.id);
        const rowB = table.get(b.id);
        rowA.played++; rowB.played++;
        rowA.scoreFor += log.totals.a;
        rowB.scoreFor += log.totals.b;
        if (log.winner === 'draw') {
          rowA.draws++; rowB.draws++; rowA.points += 1; rowB.points += 1;
        } else if (log.winner === 'a') {
          rowA.wins++; rowB.losses++; rowA.points += 3;
        } else {
          rowB.wins++; rowA.losses++; rowB.points += 3;
        }
      }
    }
  }
  const rows = [...table.values()]
    .map((r) => ({ ...r, avgScore: r.played ? r.scoreFor / r.played : 0 }))
    .sort((x, y) => y.points - x.points || y.avgScore - x.avgScore || x.name.localeCompare(y.name));
  return { baseSeed: String(baseSeed), rows, duels };
}

/**
 * Version comparison: version X and version Y face the same three opponents on
 * the same seeds. Reports totals, the difference, and every order whose outcome
 * (winner or profit for the tested bot) changed between the two versions.
 */
export function compareVersions(botX, botY, opponents, seeds) {
  const perOpponent = [];
  const changedOrders = [];
  let totalX = 0;
  let totalY = 0;
  let winsX = 0;
  let winsY = 0;
  let drawsX = 0;
  let drawsY = 0;
  for (const opponent of opponents) {
    let scoreX = 0;
    let scoreY = 0;
    let oppScoreX = 0;
    let oppScoreY = 0;
    for (const seed of seeds) {
      const logX = playDuel(botX, opponent, seed);
      const logY = playDuel(botY, opponent, seed);
      scoreX += logX.totals.a; oppScoreX += logX.totals.b;
      scoreY += logY.totals.a; oppScoreY += logY.totals.b;
      if (logX.winner === 'a') winsX++; else if (logX.winner === 'draw') drawsX++;
      if (logY.winner === 'a') winsY++; else if (logY.winner === 'draw') drawsY++;
      for (let leg = 0; leg < 2; leg++) {
        for (let i = 0; i < ORDERS_PER_DUEL; i++) {
          const ex = logX.legs[leg].events[i];
          const ey = logY.legs[leg].events[i];
          const mineX = ex.winnerBotId === botX.id ? ex.profit : 0;
          const mineY = ey.winnerBotId === botY.id ? ey.profit : 0;
          const wonX = ex.winnerBotId === botX.id;
          const wonY = ey.winnerBotId === botY.id;
          if (wonX !== wonY || mineX !== mineY) {
            changedOrders.push({
              opponent: opponent.name, seed: String(seed), leg: leg + 1, orderIndex: i,
              size: ex.size, ceiling: ex.ceiling,
              bidX: ex.bids[leg === 0 ? 0 : 1], bidY: ey.bids[leg === 0 ? 0 : 1],
              outcomeX: wonX ? `won +${mineX}` : ex.winnerBotId === opponent.id ? 'lost to opponent' : 'unfilled',
              outcomeY: wonY ? `won +${mineY}` : ey.winnerBotId === opponent.id ? 'lost to opponent' : 'unfilled',
            });
          }
        }
      }
    }
    totalX += scoreX;
    totalY += scoreY;
    perOpponent.push({
      opponent: opponent.name, scoreX, scoreY, oppScoreX, oppScoreY, diff: scoreY - scoreX,
    });
  }
  return {
    botX: { id: botX.id, name: botX.name }, botY: { id: botY.id, name: botY.name },
    seeds: seeds.map(String), perOpponent, totalX, totalY, diff: totalY - totalX,
    recordX: { wins: winsX, draws: drawsX }, recordY: { wins: winsY, draws: drawsY },
    changedOrders,
  };
}

// ------------------------------------------------------- duel log export/import

/** Export a full duel log as pretty JSON text (seed, orders, both legs, hash). */
export function exportDuelLogJson(log) {
  return JSON.stringify(log, null, 2);
}

/**
 * Import a duel log JSON text. Validates the shape and re-checks the hash, so a
 * tampered or truncated log is rejected instead of replayed as truth.
 */
export function importDuelLogJson(text) {
  let log;
  try { log = JSON.parse(text); } catch { throw new Error('Not valid JSON.'); }
  if (!log || log.format !== 'botarena-duel/v1') throw new Error('Not a botarena-duel/v1 log.');
  if (!Array.isArray(log.orders) || log.orders.length !== ORDERS_PER_DUEL) {
    throw new Error(`A duel log holds exactly ${ORDERS_PER_DUEL} orders.`);
  }
  if (!Array.isArray(log.legs) || log.legs.length !== 2) throw new Error('A duel log holds two legs.');
  for (const leg of log.legs) {
    if (!Array.isArray(leg.events) || leg.events.length !== ORDERS_PER_DUEL) {
      throw new Error('Each leg holds 30 order events.');
    }
  }
  const recomputed = duelLogHash(log);
  if (log.hash !== recomputed) {
    throw new Error(`Hash mismatch: log says ${log.hash}, contents hash to ${recomputed}.`);
  }
  return log;
}
