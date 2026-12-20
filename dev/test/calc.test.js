const assert = require("assert");
const c = require("../src/calc.js");

const W = "Wa11et1111111111111111111111111111111111111";
const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const L = 1e9;
const RENT = 0.00203928;
const near = (a, b, m = "") => assert(Math.abs(a - b) < 1e-6, `${m} ${a} != ${b}`);

// Fake jsonParsed tx.
// sol: change of the wallet's own lamports (in SOL)
// accounts: token accounts owned by wallet: {mint, pre, post (ui units, 6 dec; null = not existing), preLamports, postLamports}
function tx({ time, sol = 0, accounts = [], err = null, dex = true, foreignToken = null }) {
  const keys = [{ pubkey: W }];
  const pre = [10 * L], post = [10 * L + Math.round(sol * L)];
  const preTB = [], postTB = [];
  const tb = (i, mint, ui, owner = W) => ({
    accountIndex: i, mint, owner,
    uiTokenAmount: { amount: String(Math.round(ui * 1e6)), decimals: 6, uiAmountString: String(ui) },
  });
  accounts.forEach((a, j) => {
    const i = keys.length;
    keys.push({ pubkey: "TokAcc" + j + "x".repeat(37) });
    pre.push(Math.round((a.preLamports || 0) * L));
    post.push(Math.round((a.postLamports || 0) * L));
    if (a.pre != null) preTB.push(tb(i, a.mint, a.pre));
    if (a.post != null) postTB.push(tb(i, a.mint, a.post));
  });
  if (foreignToken) {
    const i = keys.length; keys.push({ pubkey: "Foreign" + "x".repeat(37) });
    pre.push(L); post.push(L);
    postTB.push(tb(i, foreignToken, 10, "SomeoneElse111111111111111111111111111111"));
  }
  if (dex) keys.push({ pubkey: PUMP });
  pre.push(L); post.push(L);
  return {
    blockTime: time,
    transaction: { message: { accountKeys: keys } },
    meta: { err, preBalances: pre, postBalances: post, preTokenBalances: preTB, postTokenBalances: postTB },
  };
}

const A = "MintA111111111111111111111111111111111111111";
const B = "MintB111111111111111111111111111111111111111";
const C = "MintC111111111111111111111111111111111111111";

// --- Test 1: rent nets out. Buy A for 2 SOL, opening a token account (rent paid from wallet).
// Wallet lamports drop by 2 + RENT, token account gets RENT. Sell all and close account: refund.
{
  const r = c.analyze([
    tx({ time: 100, sol: -(2 + RENT), accounts: [{ mint: A, pre: null, post: 1000, preLamports: 0, postLamports: RENT }] }),
    tx({ time: 111, sol: 0.5 + RENT, accounts: [{ mint: A, pre: 1000, post: null, preLamports: RENT, postLamports: 0 }] }),
  ], W);
  near(r.solIn, 2, "rent in"); near(r.solOut, 0.5, "rent out");
  assert.strictEqual(r.fastestSeconds, 11);
}

// --- Test 2: FIFO (ChatGPT's counterexample): buy 100 for 1, sell 100 for 2, buy 100 for 9.
{
  const acc = (pre, post) => [{ mint: A, pre, post, preLamports: RENT, postLamports: RENT }];
  const r = c.analyze([
    tx({ time: 1, sol: -1, accounts: acc(0, 100) }),
    tx({ time: 2, sol: +2, accounts: acc(100, 0) }),
    tx({ time: 3, sol: -9, accounts: acc(0, 100) }),
  ], W);
  near(r.solIn, 1, "fifo in"); near(r.solOut, 2, "fifo out"); near(r.cost, 1, "fifo pnl");
  assert.strictEqual(r.unsoldBuys, 1);
}

// --- Test 3: WSOL buy. Wallet lamports unchanged; WSOL account loses 1 SOL of lamports (and 1 WSOL).
{
  const r = c.analyze([
    tx({ time: 10, sol: 0, accounts: [
      { mint: c.WSOL_MINT, pre: 1, post: 0, preLamports: 1 + RENT, postLamports: RENT },
      { mint: B, pre: 0, post: 500, preLamports: RENT, postLamports: RENT },
    ] }),
    tx({ time: 20, sol: +0.8, accounts: [{ mint: B, pre: 500, post: 250, preLamports: RENT, postLamports: RENT }] }),
  ], W);
  near(r.solIn, 0.5, "wsol in"); near(r.solOut, 0.8, "wsol out");
}

// --- Test 4: noise is ignored
{
  const r = c.analyze([
    tx({ time: 1, sol: -3, accounts: [{ mint: C, pre: 0, post: 42, preLamports: RENT, postLamports: RENT }], err: { x: 1 } }), // failed
    tx({ time: 2, sol: -4 }), // plain transfer
    tx({ time: 3, sol: -0.000005, accounts: [{ mint: C, pre: 0, post: 50, preLamports: RENT, postLamports: RENT }] }), // claim, only fee
    tx({ time: 4, sol: -1, accounts: [{ mint: C, pre: 0, post: 50, preLamports: RENT, postLamports: RENT }], dex: false }), // no dex program
    tx({ time: 5, sol: -0.1, foreignToken: A }), // someone else's token account
    tx({ time: 6, sol: +5, accounts: [{ mint: C, pre: 100, post: 0, preLamports: RENT, postLamports: RENT }] }), // sell w/o known buy
  ], W);
  assert.strictEqual(r.tradeCount, 1, "only the unmatched sell is a trade");
  assert.strictEqual(r.matchedCoins, 0);
  near(r.solIn, 0); near(r.solOut, 0);
  assert.strictEqual(c.verdict(r), "Nothing sold yet. Technically still doing nothing.");
}

// --- Test 5: partial sells across two lots
{
  const acc = (pre, post) => [{ mint: A, pre, post, preLamports: RENT, postLamports: RENT }];
  const r = c.analyze([
    tx({ time: 1, sol: -1, accounts: acc(0, 100) }),   // lot1 0.01/token
    tx({ time: 5, sol: -3, accounts: acc(100, 200) }), // lot2 0.03/token
    tx({ time: 9, sol: +1.5, accounts: acc(200, 50) }), // sell 150: 100 from lot1 (1.0) + 50 from lot2 (1.5)
  ], W);
  near(r.solIn, 2.5); near(r.solOut, 1.5); assert.strictEqual(r.fastestSeconds, 4);
  assert.strictEqual(c.verdict(r), "An expensive hobby.");
}

console.log("all calc tests passed");
