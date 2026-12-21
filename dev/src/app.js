// ---- config ---------------------------------------------------------------
// RPC_URL: a Solana RPC endpoint. For Helius: https://mainnet.helius-rpc.com/?api-key=KEY
// Lock the key to your domain in the Helius dashboard (allowed origins), because it is visible in the page.
const CONFIG = {
  // Public endpoint so the site works now. For launch traffic switch to your own Helius URL.
  RPC_URL: "https://solana-rpc.publicnode.com",
  CARD_DOMAIN: "shouldadonenothing.com", // short domain printed on the card, e.g. "shouldadonenothing.xyz"; empty = none
  TICKER: "", // e.g. "$SHOULDA" once the coin is live; empty = not shown
  YEAR_START: 1767225600, // 2026-01-01 00:00:00 UTC
  MAX_TX: 800,        // free RPC path: one request per transaction
  MAX_TX_FAST: 5000,  // Helius getTransactionsForAddress path
  CONCURRENCY: 6,
};

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(method, params, attempt = 0) {
  const res = await fetch(CONFIG.RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (res.status === 429 && attempt < 5) { await sleep(500 * 2 ** attempt); return rpc(method, params, attempt + 1); }
  if (!res.ok) throw new Error(`RPC ${res.status}`);
  const j = await res.json();
  if (j.error) {
    if (attempt < 3 && /rate|limit|busy/i.test(j.error.message || "")) { await sleep(800 * 2 ** attempt); return rpc(method, params, attempt + 1); }
    throw new Error(j.error.message || "RPC error");
  }
  return j.result;
}

async function fetchSignatures(wallet, onProgress) {
  const sigs = [];
  let before, earliest = null, capped = false;
  outer: while (true) {
    const page = await rpc("getSignaturesForAddress", [wallet, { limit: 1000, before }]);
    if (!page.length) break;
    for (const s of page) {
      if (s.blockTime && s.blockTime < CONFIG.YEAR_START) break outer;
      if (s.err) continue;
      if (sigs.length >= CONFIG.MAX_TX) { capped = true; break outer; }
      sigs.push(s.signature);
      if (s.blockTime) earliest = s.blockTime;
    }
    before = page[page.length - 1].signature;
    onProgress(`Found ${sigs.length} transactions…`);
    if (page.length < 1000) break;
  }
  return { sigs, earliest, capped };
}

// Fast path on Helius paid plans: full transactions, 1000 per call.
// Returns null if the endpoint doesn't support it (free plans, other providers).
async function fetchFast(wallet, onProgress) {
  const txs = [];
  let token, earliest = null, capped = false;
  try {
    while (true) {
      const opts = { transactionDetails: "full", encoding: "jsonParsed", maxSupportedTransactionVersion: 1,
        sortOrder: "desc", limit: 1000, filters: { blockTime: { gte: CONFIG.YEAR_START }, status: "succeeded" } };
      if (token) opts.paginationToken = token;
      const res = await rpc("getTransactionsForAddress", [wallet, opts]);
      for (const tx of res.data || []) {
        if (txs.length >= CONFIG.MAX_TX_FAST) { capped = true; break; }
        txs.push(tx); if (tx.blockTime) earliest = tx.blockTime;
      }
      onProgress(`Read ${txs.length} transactions…`);
      token = res.paginationToken;
      if (capped || !token || !(res.data || []).length) break;
    }
  } catch (e) {
    if (txs.length === 0) return null;
  }
  return { txs, earliest, capped };
}

async function fetchTxs(sigs, onProgress) {
  const out = [];
  let i = 0, done = 0;
  async function worker() {
    while (i < sigs.length) {
      const sig = sigs[i++];
      try {
        const tx = await rpc("getTransaction", [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }]);
        if (tx) out.push(tx);
      } catch (e) { /* skip single failures */ }
      done++;
      if (done % 10 === 0 || done === sigs.length) onProgress(`Reading transactions ${done}/${sigs.length}…`);
    }
  }
  await Promise.all(Array.from({ length: CONFIG.CONCURRENCY }, worker));
  return out;
}

function isWallet(s) { return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s); }
function short(w) { return w.slice(0, 4) + "…" + w.slice(-4); }
function fmt(n) { return n.toFixed(2); }
function signed(n) { return (n < 0 ? "−" : "+") + Math.abs(n).toFixed(2); }

// ---- card -----------------------------------------------------------------
async function drawCard(r, wallet) {
  const cv = $("card");
  const ctx = cv.getContext("2d");
  const W = 1200, H = 675;
  cv.width = W; cv.height = H;
  try { await Promise.all([document.fonts.load('700 64px "Space Grotesk"'), document.fonts.load('500 28px "JetBrains Mono"')]); } catch (e) {}

  ctx.fillStyle = "#14130f"; ctx.fillRect(0, 0, W, H);
  // couch-cushion stripe
  ctx.fillStyle = "#e8e2d4"; ctx.fillRect(0, 0, W, 10);

  const pad = 64;
  ctx.fillStyle = "#e8e2d4";
  ctx.font = '700 56px "Space Grotesk", system-ui, sans-serif';
  ctx.fillText("SHOULDA DONE NOTHING.", pad, 112);

  ctx.font = '500 24px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = "#9c968a";
  const meta = [r.range || "2026", `${r.tradeCount} trades`, `${r.coins} coins`];
  if (r.fastestSeconds != null) meta.push(`fastest exit ${formatDuration(r.fastestSeconds)}`);
  ctx.fillText(meta.join("  ·  "), pad, 160);

  ctx.font = '500 30px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = "#e8e2d4";
  ctx.fillText(`SOL in ${fmt(r.solIn)}   →   SOL out ${fmt(r.solOut)}`, pad, 250);

  ctx.font = '700 22px "Space Grotesk", system-ui, sans-serif';
  ctx.fillStyle = "#9c968a";
  ctx.fillText(r.cost < 0 ? "THE COST OF DOING SOMETHING" : "WHAT DOING SOMETHING EARNED YOU", pad, 330);

  const big = `${signed(r.cost)} SOL`;
  let size = 132;
  do { ctx.font = `700 ${size}px "Space Grotesk", system-ui, sans-serif`; size -= 4; } while (ctx.measureText(big).width > 720 && size > 60);
  ctx.fillStyle = r.cost < 0 ? "#ff5a3c" : "#7bd88f";
  ctx.fillText(big, pad - 6, 460);

  ctx.font = '500 30px "Space Grotesk", system-ui, sans-serif';
  ctx.fillStyle = "#e8e2d4";
  ctx.fillText(verdict(r), pad, 535);

  drawCouch(ctx, 830, 250, 300);

  ctx.font = '500 18px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = "#6f6a60";
  const left = [CONFIG.CARD_DOMAIN, CONFIG.TICKER, wallet ? "" : "example"].filter(Boolean).join("  ·  ");
  ctx.fillText(left, pad, H - 48);
  ctx.textAlign = "right";
  ctx.fillText("completed SOL trades only · parody, not advice", W - pad, H - 48);
  ctx.textAlign = "left";
}

// The hero of the story: the couch that did nothing and won.
function drawCouch(ctx, x, y, w) {
  const u = w / 300;
  const rr = (X, Y, W, H, R) => { ctx.beginPath(); ctx.roundRect(x + X * u, y + Y * u, W * u, H * u, R * u); ctx.fill(); };
  ctx.fillStyle = "#3a352c"; rr(30, 20, 240, 110, 22);            // backrest
  ctx.fillStyle = "#4a443a"; rr(40, 34, 106, 86, 16); rr(154, 34, 106, 86, 16); // back cushions
  ctx.fillStyle = "#3a352c"; rr(0, 70, 48, 120, 18); rr(252, 70, 48, 120, 18); // arms
  ctx.fillStyle = "#57503f"; rr(44, 128, 104, 50, 12); rr(152, 128, 104, 50, 12); // seat cushions
  ctx.fillStyle = "#3a352c"; rr(30, 170, 240, 30, 8);             // base
  ctx.fillStyle = "#2b2924"; rr(46, 198, 14, 22, 3); rr(240, 198, 14, 22, 3); // legs
  ctx.font = `700 ${Math.round(18 * u)}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.fillStyle = "#7bd88f"; ctx.textAlign = "center";
  ctx.fillText("±0.00 SOL", x + 150 * u, y + 252 * u);
  ctx.font = `500 ${Math.round(14 * u)}px "JetBrains Mono", ui-monospace, monospace`;
  ctx.fillStyle = "#6f6a60";
  ctx.fillText("this couch, same period", x + 150 * u, y + 276 * u);
  ctx.textAlign = "left";
}

function siteUrl() {
  return CONFIG.CARD_DOMAIN ? `https://${CONFIG.CARD_DOMAIN}` : location.origin + location.pathname;
}

function shareText(r) {
  if (r.matchedCoins === 0) return `I haven't sold a single coin in 2026. Technically I did nothing. Check yours: ${siteUrl()}`;
  if (r.cost < 0) return `Doing nothing would have beaten me by ${Math.abs(r.cost).toFixed(2)} SOL in 2026. How much did doing something cost you? ${siteUrl()} @ShouldaNothing`;
  return `I actually beat doing nothing in 2026 (+${r.cost.toFixed(2)} SOL). Probably luck. Check yours: ${siteUrl()}`;
}

let current = null;

async function show(r, wallet) {
  current = { r, wallet };
  await drawCard(r, wallet);
  $("result").hidden = false;
  const parts = ["Matched, completed SOL trades only."];
  if (r.unsoldBuys > 0) parts.push(`Buys in ${r.unsoldBuys} coin${r.unsoldBuys === 1 ? "" : "s"} were never sold (in this window) and are left out.`);
  if (r.coverage) parts.push(r.coverage);
  $("note").textContent = parts.join(" ");
  $("result").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function run() {
  const wallet = $("wallet").value.trim();
  $("status").textContent = "";
  if (!isWallet(wallet)) { $("status").textContent = "That doesn't look like a Solana wallet address."; return; }
  if (!CONFIG.RPC_URL) { $("status").textContent = "Live lookup isn't switched on yet. Try the example."; return; }
  $("go").disabled = true;
  try {
    const set = (t) => ($("status").textContent = t);
    set("Looking up your 2026…");
    let data = await fetchFast(wallet, set);
    if (!data) {
      const { sigs, earliest, capped } = await fetchSignatures(wallet, set);
      if (!sigs.length) { set("No 2026 transactions found for this wallet."); return; }
      data = { txs: await fetchTxs(sigs, set), earliest, capped };
    }
    if (!data.txs.length) { set("No 2026 transactions found for this wallet."); return; }
    const r = analyze(data.txs, wallet);
    if (data.capped && data.earliest) {
      const d = new Date(data.earliest * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
      r.range = `since ${d}`;
      r.coverage = `Very active wallet: only your last ${data.txs.length} transactions (since ${d}, 2026) were checked.`;
    }
    set("");
    await show(r, wallet);
  } catch (e) {
    $("status").textContent = "Lookup failed (" + e.message + "). Try again in a minute.";
  } finally { $("go").disabled = false; }
}

function demo() {
  show({ tradeCount: 247, coins: 63, matchedCoins: 41, unsoldBuys: 22, solIn: 12.0, solOut: 3.1, cost: -8.9, fastestSeconds: 11 }, "");
}

function cardBlob() { return new Promise((res) => $("card").toBlob(res, "image/png")); }

async function share() {
  if (!current) return;
  const text = shareText(current.r);
  const blob = await cardBlob();
  const file = new File([blob], "shoulda-done-nothing.png", { type: "image/png" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], text }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  download(blob);
  window.open("https://x.com/intent/post?text=" + encodeURIComponent(text), "_blank", "noopener");
  $("status").textContent = "Card downloaded. Attach it to your post.";
}

function download(blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "shoulda-done-nothing.png";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

document.addEventListener("DOMContentLoaded", () => {
  $("go").addEventListener("click", run);
  $("wallet").addEventListener("keydown", (e) => { if (e.key === "Enter") run(); });
  $("demo").addEventListener("click", demo);
  $("share").addEventListener("click", share);
  $("save").addEventListener("click", async () => download(await cardBlob()));
});
