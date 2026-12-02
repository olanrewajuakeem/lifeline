/**
 * The decision the agent exists to make.
 *
 * A human facing a failed subscription payment does this badly, not through
 * carelessness but because the page does not tell them enough: "payment
 * declined" looks identical whether the card is empty, the merchant refuses the
 * scheme, or the bank was nervous for a night. So they guess — fund a card the
 * merchant will never accept, or go hunting for a new card when all that was
 * needed was to add money.
 *
 * The agent has what the human lacks: a record of what happened last time, for
 * this exact card at this exact merchant. That record turns one ambiguous
 * sentence into a decision.
 *
 * The browser work sits behind `Checkout` so this logic can be read, tested and
 * argued with on its own. Whether a card number reaches a form through the
 * Agent Vault proxy or a stub in a test is not a concern of the decision.
 */
import { classify, rank, record, type Outcome } from './compat.js'
import type { Subscription } from './subscriptions.js'

/** A card as the vault describes it. Never a number — this agent cannot see one. */
export interface VaultCard {
  id: string
  /** The holder's own name for it: "Verve", "friend's Mastercard". */
  label: string
}

export interface ChargeResult {
  /** What the page said, verbatim. Classification happens here, not in the driver. */
  message: string
  /**
   * Set when the merchant interrupted with 3-D Secure, a one-time code, a
   * CAPTCHA, or by silently blocking the agent. The attempt is neither a
   * success nor a failure of the card: it is waiting for a human, and counting
   * it either way would teach the record a lie.
   *
   * The names match the SDK's `ChallengeType` so nothing is translated between
   * the two and nothing can drift out of step.
   */
  challenge?: { kind: 'three_ds' | 'otp' | 'captcha' | 'blocked'; handoffUrl?: string }
}

/** What the agent needs a browser to be able to do. Implemented over the Agent Vault SDK. */
export interface Checkout {
  /** Sign in and report whether the subscription is currently active. */
  status(sub: Subscription): Promise<{ active: boolean; message: string }>
  /** Put this card on the account and attempt the outstanding charge. */
  charge(sub: Subscription, card: VaultCard): Promise<ChargeResult>
}

export type Step =
  | { kind: 'healthy'; message: string }
  | { kind: 'tried'; card: VaultCard; outcome: Outcome; message: string }
  | { kind: 'handoff'; card: VaultCard; challenge: NonNullable<ChargeResult['challenge']> }
  | { kind: 'recovered'; card: VaultCard }
  | { kind: 'exhausted'; reason: string }
  /** The agent could not read a merchant's wording, so it bought a reading. */
  | { kind: 'bought'; question: string; answer: Outcome }

export interface Recovery {
  merchant: string
  startedAt: string
  steps: Step[]
  recovered: boolean
}

/**
 * Attempt to bring one subscription back.
 *
 * Stops at the first success, and stops at a challenge rather than working
 * around it: a 3-D Secure step exists precisely so a human approves the
 * payment, and an agent that routed around it would be defeating the control
 * its own holder relies on. The handoff is the correct outcome, not a failure.
 */
export async function recover(
  sub: Subscription,
  cards: VaultCard[],
  checkout: Checkout,
  /**
   * Where observations go. Injected so a dry run — or a test — can decide
   * nothing is worth remembering.
   *
   * This is not a convenience. A rehearsal that wrote its imagined outcomes
   * into the real record would teach the router that a working card is dead,
   * and the router would keep acting on it long after the rehearsal was
   * forgotten. The default records; anything pretending must opt out.
   */
  remember: typeof record = record,
  /**
   * Where to buy a verdict the agent cannot reach itself. Injected so the
   * decision stays testable offline and so a dry run never spends anything.
   */
  ask?: (message: string) => Promise<Outcome | null>
): Promise<Recovery> {
  const out: Recovery = { merchant: sub.merchant, startedAt: new Date().toISOString(), steps: [], recovered: false }

  const status = await checkout.status(sub)
  if (status.active) {
    out.steps.push({ kind: 'healthy', message: status.message })
    return out
  }

  const byId = new Map(cards.map((c) => [c.id, c]))
  const order = rank(sub.merchant, [...byId.keys()])

  if (order.length === 0) {
    // Every card on file has been refused outright here. More attempts would
    // spend the plan's payment quota to re-learn a settled fact.
    out.steps.push({
      kind: 'exhausted',
      reason: `No card on file is accepted by ${sub.name}. This needs a card you do not have yet.`,
    })
    return out
  }

  for (const standing of order) {
    const card = byId.get(standing.cardId)!
    const result = await checkout.charge(sub, card)

    if (result.challenge) {
      // Not recorded as an attempt: the card was never judged.
      out.steps.push({ kind: 'handoff', card, challenge: result.challenge })
      return out
    }

    // Regexes first, because they are free and they are right most of the
    // time. Only when the agent genuinely cannot read the merchant's wording
    // does it pay a cent for someone who can — so the spend scales with
    // confusion rather than with work.
    let outcome = classify(result.message)
    if (outcome === 'unknown' && result.message.trim() && ask) {
      const bought = await ask(result.message)
      if (bought) {
        out.steps.push({ kind: 'bought', question: result.message.slice(0, 120), answer: bought })
        outcome = bought
      }
    }

    remember({ at: new Date().toISOString(), merchant: sub.merchant, cardId: card.id, outcome, detail: result.message })
    out.steps.push({ kind: 'tried', card, outcome, message: result.message })

    if (outcome === 'accepted') {
      out.steps.push({ kind: 'recovered', card })
      out.recovered = true
      return out
    }

    if (outcome === 'insufficient') {
      // The card works here; it is only empty. Moving to the next card would
      // spend an attempt to learn nothing, and would leave the holder thinking
      // their best card had failed when it had not.
      out.steps.push({
        kind: 'exhausted',
        reason: `${card.label} is accepted by ${sub.name} but has no money on it. Fund it and this will retry.`,
      })
      return out
    }
  }

  out.steps.push({
    kind: 'exhausted',
    reason: `Tried ${order.length} card(s) at ${sub.name}; none went through.`,
  })
  return out
}

/** The run, in the words the holder would use. */
export function explain(r: Recovery, sub: Subscription): string {
  const lines = [`${sub.name}`]
  for (const s of r.steps) {
    if (s.kind === 'healthy') lines.push(`  active — ${s.message}`)
    if (s.kind === 'tried') lines.push(`  tried ${s.card.label} — ${s.outcome}: ${s.message}`)
    if (s.kind === 'handoff') lines.push(`  ${s.card.label} needs you: ${s.challenge.kind.toUpperCase()}`)
    if (s.kind === 'recovered') lines.push(`  recovered with ${s.card.label}`)
    if (s.kind === 'bought') lines.push(`  asked what that meant (1c) — ${s.answer}`)
    if (s.kind === 'exhausted') lines.push(`  stopped — ${s.reason}`)
  }
  return lines.join('\n')
}
