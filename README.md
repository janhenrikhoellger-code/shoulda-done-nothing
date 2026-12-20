# Shoulda Done Nothing

Static site: paste a Solana wallet, get a card with "the cost of doing something" in 2026.

## Go live
The site already works with a free public Solana endpoint (publicnode). Before pushing traffic to it, switch to your own Helius key:

1. Free Helius account → copy the RPC URL (`https://mainnet.helius-rpc.com/?api-key=...`).
2. In the Helius dashboard, restrict the key to your domain (allowed origins). The key is visible in the page source.
3. In `index.html`, set `CONFIG.RPC_URL`, `CONFIG.CARD_DOMAIN` (your domain) and later `CONFIG.TICKER`.
4. Upload `index.html` and `fonts/` to a GitHub repo and turn on GitHub Pages, or use any static host.

## How the number works
- Free Helius plan: reads up to 800 of the wallet's 2026 transactions (getSignaturesForAddress + one getTransaction each, ~1-2 min for very active wallets).
- Helius Developer plan: uses getTransactionsForAddress automatically (up to 5,000 transactions, a few seconds). Falls back to the free path if that method isn't available.
- A trade = a tx that touches pump.fun, PumpSwap, Jupiter, Raydium, Orca, Meteora or Moonshot, changes exactly one memecoin balance, and moves at least 0.001 SOL the other way.
- SOL includes WSOL and token-account rent (rent nets out).
- Sales are matched against earlier buys of the same coin, first in first out. Unsold buys and sales without a known earlier buy are left out.

Fonts: Space Grotesk and JetBrains Mono (SIL Open Font License), self-hosted.
