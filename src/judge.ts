/**
 * Buy a judgement the agent cannot make for itself.
 *
 * Everything this agent decides rests on one distinction: did the charge fail
 * because the card is empty, or because the merchant will not take that card?
 * Those call for opposite responses — add money and retry the same card, or
 * never try that pair again — and getting it backwards is the failure mode the
 * product exists to prevent.
 *
 * `classify()` reads that from the merchant's wording with regular
 * expressions, which is brittle in exactly the way you would expect: every
 * merchant words it differently, some say only "declined", and a sentence it
 * does not recognise comes back `unknown`. Conservative, and correct — a wrong
 * `refused` loses a working card forever — but `unknown` costs a retry every
 * time.
 *
 * So when the agent cannot tell, it pays someone who can. One cent, on Celo,
 * over x402, from its own wallet. The alternative is holding an API key and a
 * billing relationship for the handful of sentences a month this agent cannot
 * parse, which is not worth having.
 *
 * Paid only on ambiguity. A message the regexes understand costs nothing, so
 * the spend scales with how confused the agent is rather than with how much
 * work it does.
 */
import { pathToFileURL } from 'node:url'
import { createPublicClient, http } from 'viem'
import { celo } from 'viem/chains'
import { ExactEvmScheme, toClientEvmSigner } from '@x402/evm'
import { ExactEvmSchemeV1 } from '@x402/evm/v1'
import { wrapFetchWithPaymentFromConfig } from '@x402/fetch'
import { account, ATTRIBUTION_TAG } from './wallet.js'
import { checkHuman } from './human.js'
import type { Outcome } from './compat.js'

const ENDPOINT = process.env.CENCORI_URL ?? 'https://gateway.usebuy.ai/cencori/v1/chat/completions'
const RPC = process.env.CELO_RPC ?? 'https://forno.celo.org'

/** USD₮ on Celo. The agent holds this; the seller takes USDC, USD₮ or USA₮. */
const USDT_ASSET = '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e'

const CELO_CAIP = 'eip155:42220'
/** v1 names the chain `celo`, which the `Network` type does not admit. */
const CELO_V1 = 'celo' as `${string}:${string}`

/**
 * The model to ask.
 *
 * This seller is currently unusable, and it is worth writing down why.
 *
 * The gateway accepts only `maximo-atlas-1.3`: anything else is refused with
 * `model must be one of "maximo-atlas-1.3"`, for free. But 1.3 is remapped
 * internally to 1.4, and the upstream answers `the model 'maximo-atlas-1.4'
 * has been retired`, naming 1.5 and `maximo-decisions-1` as current. So the
 * one value the gateway allows is the one the upstream refuses, and there is
 * no string that works.
 *
 * Worse, that failure is charged: the gateway quotes and forwards before the
 * upstream rejects, so the cent is gone. buy's listing says a bad model
 * "costs nothing", which holds only for its own pre-quote check.
 *
 * Left pointing at 1.3 deliberately — that is what the gateway asks for, and
 * the agent degrades correctly when it fails: `judge()` returns null and
 * `classify()`'s own verdict stands. Overridable once this is fixed.
 */
const MODEL = process.env.CENCORI_MODEL ?? 'maximo-atlas-1.3'

/** Listed at 0.01. Capped at three times that, so a repricing stops rather than surprises. */
const MAX_ATOMIC = 30_000n

/** What the agent has spent on judgement this run, in atomic USD₮. */
let spent = 0n
export const spentOnJudgement = () => Number(spent) / 1e6

const signer = toClientEvmSigner(account, createPublicClient({ chain: celo, transport: http(RPC) }))

const paidFetch = wrapFetchWithPaymentFromConfig(fetch, {
  // Both protocol versions: this gateway answers v1 today and the ecosystem is
  // moving to v2. Covering both costs four lines.
  schemes: [
    { network: CELO_V1, client: new ExactEvmSchemeV1(signer), x402Version: 1 },
    { network: CELO_CAIP, client: new ExactEvmScheme(signer), x402Version: 2 },
  ],
  spendControls: {
    maxAmountPerPayment: '$0.05',
    // Network-scoped and matched against the challenge's spelling, so the same
    // token needs an entry under each name or the allowance misses whichever
    // version actually arrives.
    allowedAssets: [
      { network: CELO_V1, asset: USDT_ASSET, maxAmountPerPayment: MAX_ATOMIC.toString() },
      { network: CELO_CAIP, asset: USDT_ASSET, maxAmountPerPayment: MAX_ATOMIC.toString() },
    ],
  },
  paymentRequirementsSelector: (_v, reqs) => {
    const usdt = reqs.find((r) => r.asset?.toLowerCase() === USDT_ASSET.toLowerCase())
    if (!usdt) throw new Error(`seller did not offer USD₮. Offered: ${reqs.map((r) => r.asset).join(', ')}`)
    return usdt
  },
})

const PROMPT = `You classify why a card payment failed, for an agent that will act on your answer.

Reply with exactly one word, nothing else:

insufficient - the card is valid here but has no money on it
refused      - this merchant does not accept this card or card type, and never will
burned       - the card worked here before but is now being rejected
accepted     - the payment went through
unknown      - the message does not say

"insufficient" makes the agent tell the owner to add money and retry the same card.
"refused" makes it stop using that card at this merchant forever.
Answer "unknown" rather than guess: a wrong "refused" costs the owner a working card.`

/**
 * Ask what a merchant meant, and pay for the answer.
 *
 * Returns null when the agent should keep its own verdict — the call failed,
 * the wallet is empty, the answer was not one of the words. A failed purchase
 * must never become a confident classification.
 */
export async function judge(message: string): Promise<Outcome | null> {
  if (!message.trim()) return null

  // No human behind the agent, no spending from its wallet.
  //
  // Returning null rather than throwing, because this one is recoverable: the
  // agent keeps its own verdict and the run continues. A refused *session*
  // (vault.ts) has to stop; a refused *purchase* only costs accuracy.
  const human = await checkHuman()
  if (!human.ok) {
    console.error(`  [judge] not spending: ${human.reason} — ${human.detail}`)
    return null
  }

  try {
    const res = await paidFetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 256,
        temperature: 0,
        messages: [
          { role: 'system', content: PROMPT },
          { role: 'user', content: message.slice(0, 2000) },
        ],
      }),
    })

    // Count the spend from the receipt, not from success.
    //
    // A request the gateway quotes and forwards is paid for even when the
    // upstream rejects it — a retired model returns 400 and the cent is gone,
    // which buy's own listing says does not happen. Counting only on success
    // under-reports what this agent actually costs.
    const receipt = res.headers.get('x-payment-response')
    if (receipt) spent += 10_000n

    if (!res.ok) {
      console.error(`  [judge] ${res.status}${receipt ? ' (paid anyway)' : ' (not charged)'}: ${(await res.text()).slice(0, 200)}`)
      return null
    }

    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const word = body.choices?.[0]?.message?.content?.trim().toLowerCase().replace(/[^a-z]/g, '')

    const allowed: Outcome[] = ['insufficient', 'refused', 'burned', 'accepted', 'unknown']
    const match = allowed.find((o) => o === word)
    if (!match) {
      console.error(`  [judge] unusable answer: ${JSON.stringify(word)}`)
      return null
    }
    return match
  } catch (e) {
    // The agent is not worse off than before it asked.
    console.error(`  [judge] could not buy a judgement: ${e instanceof Error ? e.message.split('\n')[0] : e}`)
    return null
  }
}

export const judgementEndpoint = ENDPOINT
export const judgementTag = ATTRIBUTION_TAG

// Runnable on its own, so the payment path can be proven without waiting for a
// merchant to say something confusing:
//
//   npm run judge -- "Your card was declined. Please try another payment method."
// Compared through pathToFileURL rather than by string concatenation: this
// project lives under "celo hackathon", and import.meta.url percent-encodes
// that space while process.argv[1] does not. Built by hand, the two never
// match and this block silently never runs.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const message = process.argv.slice(2).join(' ')
  if (!message) {
    console.error('\n  Usage: npm run judge -- "<what the merchant said>"\n')
    process.exit(1)
  }
  console.log(`\n  asking about: ${message}`)
  console.log(`  paying from ${account.address} on Celo mainnet — this is real money\n`)
  const answer = await judge(message)
  console.log(`  answer: ${answer ?? '(none — the agent keeps its own verdict)'}`)
  console.log(`  spent:  $${spentOnJudgement().toFixed(2)}\n`)
}
