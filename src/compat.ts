/**
 * Which card actually works where.
 *
 * This is the part no subscription tool has, because collecting it means
 * watching hundreds of real payment attempts. An agent that retries failed
 * payments for a living collects it as a by-product of doing its job.
 *
 * Today this knowledge exists only as gossip — "Verve won't work on Google but
 * it's fine on Netflix and Spotify", passed around in WhatsApp groups and
 * relearned by every person separately, at the cost of a lapsed subscription
 * each time. It is per merchant, not per card: the same Verve card that Google
 * refuses outright is accepted by Spotify without complaint.
 *
 * The distinction that matters is *why* a charge failed, because the right
 * response to each is opposite:
 *
 *   - `insufficient`  the card is fine, the balance is not. Retry it later,
 *                     after the holder funds it. Trying a different card here
 *                     is the wrong move and wastes a payment from the quota.
 *   - `refused`       this merchant will not take this card, and never will.
 *                     A Nigerian domestic scheme at a merchant that only takes
 *                     international ones. Never try this pair again.
 *   - `burned`        it worked here before and is now consistently refused.
 *                     The holder's story: "the card won't work for that stuff
 *                     anymore." Demote it, but do not swear it off forever.
 *   - `accepted`      it worked. Try it first next time.
 *
 * Getting this taxonomy wrong is what makes the manual version so miserable:
 * a human seeing "payment failed" cannot tell an empty card from a refused
 * scheme, so they go hunting for another card when all they needed was to add
 * money — or they keep adding money to a card that will never be accepted.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

const STORE = process.env.LIFELINE_COMPAT_LOG ?? '.cache/compat.jsonl'

export type Outcome = 'accepted' | 'insufficient' | 'refused' | 'burned' | 'unknown'

export interface Attempt {
  at: string
  /** The merchant, as a stable key: `spotify`, `google`, `netflix`. */
  merchant: string
  /** The vault's id for the card. Never a card number — this file is a record, not a wallet. */
  cardId: string
  outcome: Outcome
  /** What the page actually said, kept verbatim: the reason classification can be checked later. */
  detail?: string
}

/**
 * How many consecutive non-acceptances mark a card burned at a merchant.
 *
 * Two, not one: a single decline is far more often the bank being nervous than
 * the merchant refusing the card for good, and swearing off a working card
 * after one bad night would send the holder card-hunting for nothing.
 */
const BURN_AFTER = 2

export function record(a: Attempt): void {
  try {
    mkdirSync(dirname(STORE), { recursive: true })
    appendFileSync(STORE, JSON.stringify(a) + '\n')
  } catch {
    // Losing an observation costs future routing accuracy, never correctness.
    // The recovery in flight must not fail because a disk did.
  }
}

export function load(): Attempt[] {
  try {
    return readFileSync(STORE, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as Attempt]
        } catch {
          // A truncated final line is normal if the process died mid-append.
          return []
        }
      })
  } catch {
    return []
  }
}

export interface CardStanding {
  cardId: string
  /** Null when this pair has never been tried. */
  last: Outcome | null
  lastAt: string | null
  accepted: number
  consecutiveFailures: number
  /** True when this merchant has refused the card outright: never try it again here. */
  refused: boolean
  burned: boolean
}

/** What we know about one card at one merchant. */
export function standing(merchant: string, cardId: string, log = load()): CardStanding {
  const rows = log.filter((a) => a.merchant === merchant && a.cardId === cardId)
  const last = rows[rows.length - 1]

  let consecutiveFailures = 0
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i]!.outcome === 'accepted') break
    // An empty card is not evidence against the pairing, so it does not count
    // toward burning: the merchant never got the chance to refuse it.
    if (rows[i]!.outcome === 'insufficient') continue
    consecutiveFailures++
  }

  return {
    cardId,
    last: last?.outcome ?? null,
    lastAt: last?.at ?? null,
    accepted: rows.filter((a) => a.outcome === 'accepted').length,
    consecutiveFailures,
    refused: rows.some((a) => a.outcome === 'refused'),
    burned: consecutiveFailures >= BURN_AFTER,
  }
}

/**
 * The order to try cards at a merchant, best first.
 *
 * Cards the merchant has refused outright are dropped, not demoted: trying one
 * again spends a payment from the plan quota to learn something already known.
 *
 * Everything else is ranked by what the record says, with one deliberate
 * exception — a card that merely ran out of money keeps its place, because the
 * holder may well have funded it since, and it is still the card that works
 * here.
 */
export function rank(merchant: string, cardIds: string[], log = load()): CardStanding[] {
  return cardIds
    .map((id) => standing(merchant, id, log))
    .filter((s) => !s.refused)
    .sort((a, b) => {
      if (a.burned !== b.burned) return a.burned ? 1 : -1
      if (a.accepted !== b.accepted) return b.accepted - a.accepted
      // Never tried beats known-bad: an unknown card might work, a failing one
      // has already told us it does not.
      const score = (s: CardStanding) => (s.last === null ? 1 : s.consecutiveFailures > 0 ? 2 : 0)
      return score(a) - score(b)
    })
}

/**
 * Classify what a checkout page said.
 *
 * Deliberately conservative: anything not clearly recognised is `unknown`
 * rather than guessed at, because a wrong classification teaches the router a
 * lie it will keep acting on. An unknown costs one retry; a mislabelled
 * `refused` loses a working card forever.
 */
export function classify(message: string): Outcome {
  const m = message.toLowerCase()

  if (/insufficient|not enough|low balance|declined due to funds|nsf\b/.test(m)) return 'insufficient'

  if (
    /not supported|unsupported card|card type is not|we don'?t accept|cannot be used|not accepted|invalid card type|unsupported payment method/.test(
      m
    )
  ) {
    return 'refused'
  }

  if (/approved|payment successful|thank you|subscription (is )?active|renewed/.test(m)) return 'accepted'

  // "Declined" on its own says nothing about why — issuer, merchant, or funds.
  // It is a failure, and that is all it is allowed to mean here.
  if (/declin|unable to process|payment failed|could not be charged/.test(m)) return 'unknown'

  return 'unknown'
}
