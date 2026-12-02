/**
 * The page a judge opens.
 *
 * Built from the real logs rather than written by hand, so it cannot claim
 * more than the agent actually did. Where the record is thin it says so: two
 * observations, both inconclusive, is the truth today and a page asserting a
 * rich compatibility table would contradict the repo it links to.
 *
 * Built locally and committed, not rebuilt on deploy: the logs live in
 * .cache/, which is gitignored and does not exist on a build server, so a
 * rebuild there would quietly publish a page claiming zero observations. The
 * published page is therefore a dated snapshot of real runs, which is what it
 * should be — the alternative is a live page that is always empty.
 *
 *   npm run site      writes public/index.html
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { load, type Attempt } from './compat.js'
import { SUBSCRIPTIONS } from './subscriptions.js'

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const WALLET = '0xb353fc4A428C020A77c943428045286c4741a151'
const TAG = 'celo_ac9ec3fe5605'
const AGENT_ID = '217'

/** Every payment this agent has made, with the receipt. Hand-listed because the chain is the record, not a log file. */
const PAYMENTS = [
  {
    what: 'Judgement on a decline message it could not read',
    seller: 'cencori/inference, through the buy gateway',
    amount: '0.01 USD₮',
    tx: '0x7a88614b533920c0c534791840ff6bbd63b20fd6c2bc988f74be9b0cc68f12a1',
    note: 'Paid, and the upstream model returned an error. Written up below.',
  },
  {
    what: 'Converted gas into working capital',
    seller: 'Uniswap v3 on Celo',
    amount: '50 CELO → 2.95 USD₮',
    tx: '0x35372e5a01edc287b7c719db6a4af6bb0d2beafc2df9d7fe08a04d18c136149d',
    note: 'The approve leg, and the first tagged transaction from this wallet.',
  },
]

const rows = load()
const byPair = new Map<string, Attempt[]>()
for (const a of rows) {
  const k = `${a.merchant}\u0000${a.cardId}`
  byPair.set(k, [...(byPair.get(k) ?? []), a])
}

const runs = (() => {
  try {
    return readFileSync('.cache/runs.jsonl', 'utf8').trim().split('\n').filter(Boolean).length
  } catch {
    return 0
  }
})()

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lifeline</title>
<meta name="description" content="An agent that keeps subscriptions alive when a card fails.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  :root {
    --bg:#0B1014; --ink:#E8EEF2; --dim:#7D8F9B; --faint:#1C262D; --line:#17222A;
    --live:#6EE7A8; --bad:#E8876A;
    --serif:"Instrument Serif", ui-serif, Georgia, serif;
    --mono:"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  * { box-sizing:border-box; }
  body {
    margin:0; padding:3.5rem 1rem 6rem; background:var(--bg); color:var(--ink);
    font-family:var(--mono); font-size:14px; line-height:1.65;
    -webkit-font-smoothing:antialiased;
  }
  main { max-width:62rem; margin:0 auto; }
  h1 { font-family:var(--serif); font-weight:400; font-size:3.4rem; margin:0; letter-spacing:-.01em; }
  .sub { font-family:var(--serif); font-style:italic; font-size:1.3rem; color:var(--dim); margin:.2rem 0 0; }
  .lede { color:var(--dim); margin:1.75rem 0 0; max-width:58ch; }
  h2 {
    font-family:var(--serif); font-weight:400; font-size:1.65rem;
    margin:3.5rem 0 .5rem; padding-top:1.75rem; border-top:1px solid var(--line);
  }
  p { max-width:62ch; }
  .meta { display:grid; grid-template-columns:repeat(auto-fit,minmax(9rem,1fr)); gap:1.5rem; margin:2.5rem 0 0; }
  .meta b { display:block; font-weight:500; font-size:1.05rem; word-break:break-all; }
  .meta span { color:var(--dim); font-size:.68rem; letter-spacing:.14em; text-transform:uppercase; }
  table { width:100%; border-collapse:collapse; margin:1.25rem 0 0; font-size:.82rem; }
  th { text-align:left; color:var(--dim); font-weight:400; font-size:.68rem; letter-spacing:.12em; text-transform:uppercase; padding:0 .8rem .6rem 0; }
  td { padding:.6rem .8rem .6rem 0; border-top:1px solid var(--line); vertical-align:top; }
  a { color:var(--live); text-decoration:none; border-bottom:1px solid transparent; }
  a:hover { border-bottom-color:currentColor; }
  code { color:var(--dim); font-size:.8rem; word-break:break-all; }
  .ok { color:var(--live); } .no { color:var(--bad); }
  footer { margin-top:4rem; padding-top:1.75rem; border-top:1px solid var(--line); color:var(--dim); font-size:.8rem; max-width:62ch; }
  @media (max-width:560px) { h1 { font-size:2.4rem; } body { padding-top:2.5rem; } }
</style>
</head>
<body>
<main>
  <h1>Lifeline</h1>
  <p class="sub">your payment failed; this logs in and fixes it</p>
  <p style="color:var(--dim);font-size:.75rem;margin:.75rem 0 0">snapshot of real runs, ${new Date().toISOString().slice(0, 10)}</p>

  <p class="lede">
    When a subscription payment fails, the page says <em>declined</em> — whether the card is
    empty, the merchant will not take that card, or the bank was nervous for one night.
    Those call for opposite responses, so the guess is usually wrong: money added to a card
    that will never be accepted, or an afternoon hunting for a new card when all that was
    needed was a top-up. Lifeline keeps the record that makes the sentence readable, and
    acts on it.
  </p>

  <section class="meta">
    <div><b>${AGENT_ID}</b><span>ERC-8004 &amp; Self</span></div>
    <div><b>${rows.length}</b><span>card observations</span></div>
    <div><b>${runs}</b><span>recovery runs</span></div>
    <div><b>${PAYMENTS.length}</b><span>payments on Celo</span></div>
  </section>

  <h2>One address, three identities</h2>
  <p>
    The wallet that sends every transaction is the same address that holds the ERC-8004
    agent identity and the Self proof that a real person stands behind it. Registering them
    separately would have left three identities with nothing tying them together.
  </p>
  <table>
    <tr><th>Agent wallet</th><td><a href="https://celoscan.io/address/${WALLET}"><code>${WALLET}</code></a></td></tr>
    <tr><th>ERC-8004</th><td>agent ${AGENT_ID}, on Celo mainnet</td></tr>
    <tr><th>Self Agent ID</th><td>agent ${AGENT_ID} — a passport proof, no personal data shared</td></tr>
    <tr><th>Attribution</th><td><code>${TAG}</code>, applied at the wallet client so no call site can omit it</td></tr>
  </table>

  <h2>What it pays for</h2>
  <p>
    An agent that signs into accounts and puts cards into checkout forms must know when it
    cannot read something. Telling <em>insufficient funds</em> from <em>card type not
    supported</em> is the judgement everything else rests on, and a regular expression is
    not trustworthy across every merchant's wording — so when the agent cannot tell, it
    buys a reading for a cent over x402, from its own wallet. Only on ambiguity: a message
    it understands costs nothing.
  </p>
  <table>
    <tr><th>What</th><th>Seller</th><th>Paid</th><th>Receipt</th></tr>
    ${PAYMENTS.map(
      (p) => `<tr>
      <td>${esc(p.what)}<br><span style="color:var(--dim)">${esc(p.note)}</span></td>
      <td>${esc(p.seller)}</td>
      <td>${esc(p.amount)}</td>
      <td><a href="https://celoscan.io/tx/${p.tx}"><code>${p.tx.slice(0, 14)}…</code></a></td>
    </tr>`
    ).join('')}
  </table>
  <p style="color:var(--dim);font-size:.82rem">
    x402 settles as an EIP-3009 authorisation, so the transaction's sender is the
    facilitator that broadcast it. The payer is in the ERC-20 <em>Transfer</em> log.
  </p>

  <h2>What it has learned</h2>
  <p>
    Which card works at which merchant, recorded from real attempts. This is the part no
    subscription tool has, because collecting it means watching real payments fail.
  </p>
  ${
    rows.length === 0
      ? '<p class="no">Nothing yet.</p>'
      : `<table>
    <tr><th>Merchant</th><th>Card</th><th>Attempts</th><th>Last outcome</th></tr>
    ${[...byPair.entries()]
      .map(([k, list]) => {
        const [merchant, cardId] = k.split('\u0000')
        const last = list[list.length - 1]!
        return `<tr>
        <td>${esc(merchant!)}</td>
        <td><code>${esc(cardId!)}</code></td>
        <td>${list.length}</td>
        <td class="${last.outcome === 'accepted' ? 'ok' : last.outcome === 'refused' ? 'no' : ''}">${esc(last.outcome)}</td>
      </tr>`
      })
      .join('')}
  </table>
  <p style="color:var(--dim);font-size:.82rem">
    Both observations so far are <em>inconclusive</em>, and that is the honest state. Most
    runs ended at a sign-in step where the site emailed a code to the account holder — the
    agent hands that over rather than typing a code that is not its own, which is the
    correct outcome and not a recovery.
  </p>`
  }

  <h2>Watching</h2>
  <table>
    <tr><th>Subscription</th><th>What lapsing costs</th></tr>
    ${SUBSCRIPTIONS.map(
      (s) => `<tr><td>${esc(s.name)}</td><td style="color:var(--dim)">${esc(s.matters ?? '')}</td></tr>`
    ).join('')}
  </table>
  <p>
    Music stopping is the mild case. The same failure on a <strong>domain renewal</strong>
    can lose the domain outright, and on hosting it takes the site down — identical
    mechanism, permanent consequence.
  </p>

  <h2>Honest limits</h2>
  <footer>
    <p>
      <strong>It cannot make a merchant accept a card.</strong> Google refuses Verve
      outright; no agent changes that. What it can do is recognise the refusal, stop
      spending attempts on it, and say so in seconds instead of after three days of silent
      retries and a paused membership.
    </p>
    <p>
      <strong>The judgement seller is broken.</strong> The gateway accepts only
      <code>maximo-atlas-1.3</code>, remaps it to 1.4 internally, and the upstream answers
      that 1.4 is retired. No model string works — and the failure is charged, because the
      gateway quotes and forwards before the upstream rejects. buy's listing says a bad
      model costs nothing; that holds only for its own pre-quote check. The agent degrades
      correctly: the purchase returns nothing and its own verdict stands.
    </p>
    <p>
      <strong>Reading a page is limited by design.</strong> Once a credential has been
      filled, the proxy refuses snapshots for the rest of the session — a page holding
      someone's real password should not be readable by the agent that typed it. So the
      agent interrogates the page one phrase at a time instead of reading it.
    </p>
    <p>
      <a href="https://github.com/olanrewajuakeem/lifeline">source</a> ·
      Celo mainnet · built for Agents Open for Business
    </p>
  </footer>
</main>
</body>
</html>
`

mkdirSync('public', { recursive: true })
writeFileSync('public/index.html', html)
console.log(`\n  public/index.html — ${(html.length / 1024).toFixed(1)}KB`)
console.log(`  ${rows.length} observation(s), ${runs} run(s), ${PAYMENTS.length} payment(s)\n`)
