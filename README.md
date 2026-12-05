<p align="center">
  <img src="assets/logo.svg" width="96" alt="Lifeline">
</p>

# Lifeline

**Every subscription tool tells you your payment failed. This one logs in and fixes it.**

Live: [lifeline-two-beta.vercel.app](https://lifeline-two-beta.vercel.app) · Celo mainnet · agent [`0xb353fc…a151`](https://celoscan.io/address/0xb353fc4A428C020A77c943428045286c4741a151) · ERC-8004 & Self agent `217`

---

A card fails. The service lapses. Days later you notice, log in, dig out another card, re-enter the number, the expiry, the CVV, the billing address — and then do it again on the next service, and again next month.

For a Nigerian that is not an occasional annoyance, it is routine. Bank international toggles flip off, FX limits bite, the card BIN is refused. **The failure is normal; the recovery is manual every single time.**

## The problem is that "declined" means four different things

This is the part that makes the manual version so miserable, and it is the whole reason this agent exists.

A checkout says *declined* whether:

| what actually happened | what you should do |
|---|---|
| the card is valid here but empty | add money, retry **the same card** |
| the merchant will not take this card, ever | **never** try that pair again |
| it worked here before and now does not | demote it, do not swear it off |
| the bank was nervous for one night | retry shortly |

A human cannot tell these apart from the page, so they guess — and the guess is usually wrong in an expensive direction. Money added to a card the merchant will never accept. An afternoon spent hunting for a new card when all that was needed was a top-up.

**Google refuses Verve outright. Spotify and Netflix accept the same card without complaint.** That knowledge exists today only as gossip in WhatsApp groups, relearned by every person separately at the cost of a lapsed subscription each time.

## What it does

`src/compat.ts` keeps the record that makes the sentence readable: per card, per merchant, what happened and why. `src/recover.ts` routes the next attempt from it.

- **Refused pairs are dropped, not demoted.** Retrying one spends an attempt from a capped quota to re-learn a settled fact.
- **An empty card keeps its place.** It is still the card that works there, and switching away would spend an attempt to learn nothing while telling the holder their best card had died.
- **A card is burned after two consecutive refusals, not one.** A single decline is far more often a nervous bank than a merchant refusing for good, and swearing off a working card sends the holder card-hunting for nothing.
- **A proxy error, a network failure, or an interrupted challenge is never recorded as a card failure.** Mislabelling a dropped connection as "refused" would teach the router that a working card is dead, and it would keep acting on that long after the connection was forgotten.

```sh
npm run demo     # the decision, against a scripted merchant, no network, no money
npm run check    # the real thing
npm run check -- --dry    # decide, contact nobody, record nothing
```

`npm run demo` is worth thirty seconds. Its third case is the one that matters:

```
Spotify Premium
  tried Verve — insufficient: Your card was declined due to insufficient funds.
  stopped — Verve is accepted by Spotify Premium but has no money on it.
            Fund it and this will retry.
```

A human sees "declined" and goes card-hunting. The agent knows Verve *works* at Spotify, reads the reason, and stops — because the fix is money, not a different card.

## It buys the one judgement it cannot make

Everything above rests on telling *insufficient funds* from *card type not supported*. `classify()` reads that from the merchant's wording with regular expressions, which is brittle in exactly the way you would expect: every merchant words it differently, some say only "declined", and a sentence it does not recognise comes back `unknown`. Conservative and correct — a wrong `refused` loses a working card forever — but every `unknown` costs a retry.

So when the agent cannot tell, it pays a cent for a reading, over x402, from its own wallet. **Only on ambiguity**, so the spend scales with how confused it is rather than with how much work it does. A failed purchase never becomes a confident classification: `judge()` returns null and the agent's own verdict stands.

| | |
|---|---|
| paid | [`0x7a88614b…`](https://celoscan.io/tx/0x7a88614b533920c0c534791840ff6bbd63b20fd6c2bc988f74be9b0cc68f12a1) — 0.01 USD₮ to the buy gateway |
| first tagged transaction | [`0x35372e5a…`](https://celoscan.io/tx/0x35372e5a01edc287b7c719db6a4af6bb0d2beafc2df9d7fe08a04d18c136149d) |
| attribution | `celo_ac9ec3fe5605`, applied at the wallet client so no call site can omit it |

**Read those through their `Transfer` logs, not the `from` field.** x402 settles as an EIP-3009 authorisation: the agent wallet signs and a facilitator broadcasts, so the transaction's sender is the facilitator. Judging by the sender would attribute every x402 payment on Celo to a handful of facilitators.

## One address, three identities

The wallet that sends every transaction is the same address that holds the ERC-8004 agent identity and the Self proof that a real person stands behind it. Registering them separately would have left three identities with nothing tying them to each other.

That proof is not decoration here. **This agent signs into people's accounts and puts cards into checkout forms** — the exact capability you would not hand to an anonymous requester. `wallet-free` registration, so Self generates the key and the agent's own address owns the soulbound NFT.

### The proof is a gate, not a badge

`src/human.ts` reads Self's registry on Celo mainnet (`0xaC3DF9ABf80d0F5c020C06B04Cced27763355944`) and decides whether the agent may act. It is called in the two places where something irreversible would otherwise begin:

| where | what is refused |
|---|---|
| `openBrowser()` in `src/vault.ts` | the browser never launches, so no password and no card can be filled |
| `judge()` in `src/judge.ts` | no money leaves the wallet |

Four separate things have to hold, and each failure is reported as itself rather than as "not verified":

- **`ownerOf(217)` is this wallet.** Otherwise the agent would be pointing at an identity it does not own — an agent id is just a number you can type into a config file.
- **`hasHumanProof`.** A registered agent is not a proven one.
- **`isProofFresh`.** A lapsed proof refuses and says when it lapsed.
- **`getProofProvider(217) == selfProofProvider()`.** An agent id can carry a proof attested by an arbitrary provider contract, so "has a proof" is the wrong question; "has a proof from the provider we trust" is the right one.

**It fails closed.** An RPC timeout or a reverted read refuses the session — it does not proceed and hope. The failure mode of failing open is a card going into a checkout on behalf of nobody, so this is the only defensible direction even though it means the agent stops when the chain is unreachable. There is deliberately no override flag: a gate with a bypass is a log line.

```sh
npm run human                      # run the gate alone, print the verdict, exit non-zero if refused
npm run self-register              # testnet rehearsal, mock passport
npm run self-register -- --mainnet # the real one
npm run verify -- 0x<hash>         # did that transaction carry the tag?
```

```
  Self Agent ID gate
  ------------------
  agent id     217
  registry     0xaC3DF9ABf80d0F5c020C06B04Cced27763355944
  wallet       0xb353fc4A428C020A77c943428045286c4741a151

  verdict      ALLOWED
  owner        0xb353fc4A428C020A77c943428045286c4741a151 (same address that signs transactions)
  proof        live, expires 2027-11-25 (354 days)
  this human   1 agent(s) registered
```

Verify the **first** transaction, before sending a second. An untagged transaction can never be credited, nothing reports an error when one goes out bare, and there is no backfill.

## Why this matters more than music

Music stopping is the mild case. The same failure on a **domain renewal can lose you the domain outright**, and on hosting it takes the site down. Identical mechanism, permanent consequence — and both are billed to the same card that keeps getting refused.

## Honest limits

- **It cannot make a merchant accept a card.** Google refuses Verve; no agent changes that. What it can do is recognise the refusal, stop spending attempts on it, and say *"this needs a card you do not have yet"* in seconds instead of after three days of silent retries and a paused membership.
- **The judgement seller is currently broken, and charges for it.** The gateway accepts only `maximo-atlas-1.3`, remaps it to 1.4 internally, and the upstream answers that 1.4 is retired, naming 1.5 as current. No model string works. And the failure is billed, because the gateway quotes and forwards before the upstream rejects — buy's own listing says a bad model costs nothing, which holds only for its pre-quote check. The agent degrades correctly; the cent is still gone.
- **The compatibility record is thin: two observations, both inconclusive.** Most runs ended at a sign-in step where the site emailed a code to the account holder. The agent hands that over rather than typing a code that is not its own — the correct outcome, and not a recovery.
- **Reading a page is limited by design.** Once a credential has been filled the proxy refuses snapshots for the rest of the session, so the agent interrogates the page one phrase at a time instead of reading it. A page holding someone's real password should not be readable by the agent that typed it, so this is right — it just makes everything harder.
- **Spotify was never actually broken.** There was no live failure to recover there, so what it demonstrates is the mechanism, not a rescue. The real failure during this build was a paused YouTube Premium membership, on the one service that refuses the only card in the vault.

## What it is built on

Agent Vault holds the logins and cards; the agent fills **mock tokens** and the proxy substitutes the real values inside its own browser, at the moment the merchant's form receives them. That is the precondition for this product existing at all — giving an agent a password and a card number would be reckless, and this way nobody has to.

Spotify's sign-in is discovered at runtime rather than hardcoded: `snapshot({ selectors: true })` returns a footer mapping each field to the selector a fill actually takes. The registry has no recipe for Spotify, Netflix or Google, so there was nothing to borrow — and nothing Nigerian-facing in it at all.

```sh
npm run catalog   # what this API key can see
npm run peek -- <url>   # the page as the agent sees it
npm run recipes   # what the registry already knows
```

---

*Built for Agents Open for Business, Celo. Tested where payment failure is routine, useful anywhere it is occasional.*
