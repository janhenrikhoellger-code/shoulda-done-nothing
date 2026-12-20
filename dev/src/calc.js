// Shoulda Done Nothing — core calculation (v2, after ChatGPT review).
// Works on raw Solana RPC transactions (getTransaction, jsonParsed),
// using balance deltas plus a DEX-program check.

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const IGNORED_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BeJ6dJr", // USDT
]);
// A tx only counts as a trade if one of these programs is involved (outer or via CPI,
// so trading bots that route into these are covered too).
const DEX_PROGRAMS = new Set([
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P", // pump.fun bonding curve
  "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA", // PumpSwap AMM
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", // Jupiter v6
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", // Raydium AMM v4
  "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", // Raydium CPMM
  "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", // Raydium CLMM
  "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj", // Raydium LaunchLab
  "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc", // Orca Whirlpool
  "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", // Meteora DLMM
  "Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB", // Meteora pools
  "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG", // Meteora DAMM v2
  "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN", // Meteora dynamic bonding curve
  "MoonCVVNZFSYkqNXP6bxHLPL6QQJiMagDL3qcqUQTrG", // Moonshot
]);
const LAMPORTS = 1e9;
const MIN_SOL = 0.001; // ignore dust (claims, airdrops where only the fee was paid)

function accountKeyList(tx) {
  const keys = tx.transaction.message.accountKeys || [];
  const list = keys.map((k) => (typeof k === "string" ? k : k.pubkey));
  const loaded = tx.meta && tx.meta.loadedAddresses;
  if (loaded) list.push(...(loaded.writable || []), ...(loaded.readonly || []));
  return list;
}

function touchesDex(keys) {
  for (const k of keys) if (DEX_PROGRAMS.has(k)) return true;
  return false;
}

// Raw integer amount as BigInt, decimals as number.
function rawAmount(tb) {
  const a = tb.uiTokenAmount || {};
  return { raw: BigInt(a.amount || "0"), dec: a.decimals || 0 };
}

// Returns {time, solDelta, tokenDeltas: {mint: qty}} for the wallet, or null.
// solDelta = wallet lamports + lamports of the wallet's own token accounts.
// That way rent for token accounts (opened on buy, refunded on close) nets out,
// and WSOL is captured through its account lamports.
function walletDeltas(tx, wallet) {
  if (!tx || !tx.meta || tx.meta.err) return null;
  const meta = tx.meta;
  if (!meta.preBalances || !meta.postBalances) return null;
  const keys = accountKeyList(tx);
  const idx = keys.indexOf(wallet);
  if (idx < 0) return null;

  const ownedAccounts = new Set();
  const raw = {}; // mint -> {delta: BigInt, dec}
  const add = (tb, sign) => {
    if (tb.owner !== wallet) return;
    ownedAccounts.add(tb.accountIndex);
    const { raw: r, dec } = rawAmount(tb);
    const cur = raw[tb.mint] || { delta: 0n, dec };
    cur.delta += sign > 0 ? r : -r;
    raw[tb.mint] = cur;
  };
  (meta.preTokenBalances || []).forEach((tb) => add(tb, -1));
  (meta.postTokenBalances || []).forEach((tb) => add(tb, +1));

  let lamports = meta.postBalances[idx] - meta.preBalances[idx];
  for (const ai of ownedAccounts) {
    if (ai === idx || ai == null) continue;
    lamports += (meta.postBalances[ai] || 0) - (meta.preBalances[ai] || 0);
  }

  const tokenDeltas = {};
  for (const [mint, v] of Object.entries(raw)) {
    if (mint === WSOL_MINT || v.delta === 0n) continue; // WSOL already in account lamports
    tokenDeltas[mint] = Number(v.delta) / Math.pow(10, v.dec);
  }
  return { time: tx.blockTime || 0, solDelta: lamports / LAMPORTS, tokenDeltas, dex: touchesDex(keys) };
}

// Classify a transaction as a SOL<->token trade for exactly one memecoin.
function classify(d) {
  if (!d || !d.dex) return null;
  const mints = Object.keys(d.tokenDeltas);
  if (mints.length !== 1) return null;
  const mint = mints[0];
  if (IGNORED_MINTS.has(mint)) return null;
  const qty = d.tokenDeltas[mint];
  if (Math.abs(d.solDelta) < MIN_SOL) return null;
  if (qty > 0 && d.solDelta < 0) return { side: "buy", mint, qty, sol: -d.solDelta, time: d.time };
  if (qty < 0 && d.solDelta > 0) return { side: "sell", mint, qty: -qty, sol: d.solDelta, time: d.time };
  return null;
}

// FIFO lot matching. A sale is only matched against earlier buys.
// Sold tokens without a known earlier buy (bought before the window, received
// by transfer) are left out, and so are buys that were never sold.
function summarize(trades) {
  const sorted = [...trades].sort((a, b) => a.time - b.time);
  const lots = {}; // mint -> [{qty, costPerToken, time}]
  const coins = new Set();
  const perMint = {}; // mint -> pnl
  let solIn = 0, solOut = 0, fastest = null, tradeCount = 0;

  for (const t of sorted) {
    coins.add(t.mint);
    tradeCount++;
    const q = (lots[t.mint] = lots[t.mint] || []);
    if (t.side === "buy") {
      q.push({ qty: t.qty, costPerToken: t.sol / t.qty, time: t.time });
      continue;
    }
    let remaining = t.qty;
    let matchedQty = 0, matchedCost = 0;
    while (remaining > 1e-12 && q.length) {
      const lot = q[0];
      const take = Math.min(lot.qty, remaining);
      matchedQty += take;
      matchedCost += take * lot.costPerToken;
      const hold = t.time - lot.time;
      if (hold >= 0 && (fastest == null || hold < fastest)) fastest = hold;
      lot.qty -= take;
      remaining -= take;
      if (lot.qty <= 1e-12) q.shift();
    }
    if (matchedQty <= 0) continue;
    const back = t.sol * (matchedQty / t.qty);
    solIn += matchedCost;
    solOut += back;
    perMint[t.mint] = (perMint[t.mint] || 0) + back - matchedCost;
  }

  let unsoldBuys = 0;
  for (const q of Object.values(lots)) if (q.some((l) => l.qty > 1e-9)) unsoldBuys++;
  let worst = null;
  for (const [mint, pnl] of Object.entries(perMint)) if (!worst || pnl < worst.pnl) worst = { mint, pnl };

  return {
    tradeCount, coins: coins.size, matchedCoins: Object.keys(perMint).length, unsoldBuys,
    solIn, solOut, cost: solOut - solIn, fastestSeconds: fastest, worst,
  };
}

function analyze(txs, wallet) {
  const trades = [];
  for (const tx of txs) {
    const t = classify(walletDeltas(tx, wallet));
    if (t) trades.push(t);
  }
  return summarize(trades);
}

function formatDuration(s) {
  if (s == null) return "–";
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
}

// Verdicts: lines 2-7 by ChatGPT, round 4.
function verdict(r) {
  if (r.matchedCoins === 0) return "Nothing sold yet. Technically still doing nothing.";
  const ratio = r.solIn > 0 ? r.solOut / r.solIn : 1;
  if (ratio >= 1.1) return "Unfortunately, it worked.";
  if (ratio >= 0.95) return "All that work for nothing.";
  if (ratio >= 0.75) return "Death by a thousand clicks.";
  if (ratio >= 0.5) return "An expensive hobby.";
  if (ratio >= 0.2) return "You paid for the plot.";
  return "Doing nothing was the alpha.";
}

if (typeof module !== "undefined") {
  module.exports = { walletDeltas, classify, summarize, analyze, verdict, formatDuration, WSOL_MINT, DEX_PROGRAMS };
}
