/**
 * The bridge between the decision and the browser.
 *
 * `recover.ts` decides which card to try and why. This file drives the page.
 * They are separate so the decision can be read and argued with without anyone
 * having to think about selectors.
 *
 * Nothing here ever sees a card number. The SDK fills *mock tokens* — opaque
 * strings standing in for real values — and the Agent Vault proxy substitutes
 * the real card, password or address inside its own browser at the moment the
 * merchant's form receives it. That is why this product can exist at all:
 * handing an agent a password and a card number would be reckless, and this way
 * nobody has to.
 */
import {
  chromium,
  listTokens,
  SelfAgentPayError,
  type SdkBrowser,
  type SdkPage,
  type TokenCatalog,
} from '@agentvault/playwright'
import type { Checkout, ChargeResult, VaultCard } from './recover.js'
import type { Subscription } from './subscriptions.js'

/**
 * Refuse to type the owner's real card unless this run was meant to.
 *
 * An API key can be set to fill a test card instead of the real one. Every run
 * during development should use such a key, and the default here is to insist
 * on it: a development run that quietly charges a real Verve card is a far
 * worse outcome than one that refuses to start.
 *
 * `verificationOnly()` is also false on a proxy too old to answer, so false
 * means "not proven safe" rather than "proven dangerous" — and the unknown is
 * treated as dangerous, because the cost of being wrong is someone's money.
 */
const ALLOW_REAL_CARD = process.env.LIFELINE_ALLOW_REAL_CARD === '1'

export async function openBrowser(): Promise<SdkBrowser> {
  const browser = await chromium.launch()
  if (!browser.verificationOnly() && !ALLOW_REAL_CARD) {
    await browser.close()
    throw new Error(
      'This API key would fill a real card. Use a key set to "fill a test card"\n' +
        '  for development, or set LIFELINE_ALLOW_REAL_CARD=1 if you mean it.'
    )
  }
  return browser
}

/**
 * A stable key for a card, for the compatibility record.
 *
 * The catalog has no id, and the mock number token is per-session, so neither
 * can key a record that has to outlive the run. Brand plus last four is stable,
 * readable in a log a human checks, and discloses nothing: last four alone
 * cannot be charged, and the file is gitignored regardless.
 */
export const cardKey = (brand: string, last4: string) => `${brand}-${last4}`.toLowerCase().replace(/\s+/g, '')

/** The cards this key may use, as the decision layer wants them. Never a number. */
export async function cards(url?: string): Promise<VaultCard[]> {
  const catalog: TokenCatalog = await listTokens(url ? { url } : undefined)
  return catalog.cards.map((c) => ({
    id: cardKey(c.brand, c.last4),
    // The holder's own name first: a report they read should use their words.
    label: c.nickname ?? `${c.brand} ••${c.last4}`,
  }))
}

/**
 * Read what the page is saying.
 *
 * `observe()` returns structured booleans — "there is an error" — but not the
 * words, and the words are the whole point: "insufficient funds" and "card type
 * not supported" are both errors and call for opposite responses. `snapshot()`
 * returns the tree, which is where the sentence actually is.
 *
 * Taken whole rather than hunted for by selector, because merchants put the
 * decline reason in wildly different places, and `classify()` is conservative
 * enough that extra text costs nothing while a missed message costs the
 * decision.
 */
async function pageText(page: SdkPage): Promise<string> {
  try {
    const tree = await page.snapshot({ depth: 30 })
    const raw = typeof tree === 'string' ? tree : JSON.stringify(tree)
    return raw.replace(/\s+/g, ' ').trim().slice(0, 6000)
  } catch {
    // An unreadable page is not evidence about a card. Empty text classifies as
    // `unknown`, which costs one retry; a guess could cost a working card.
    return ''
  }
}

/** A `Checkout` backed by the Agent Vault proxy. */
export function vaultCheckout(browser: SdkBrowser): Checkout {
  return {
    async status(sub: Subscription) {
      const context = await browser.newContext()
      const page = await context.newPage()
      try {
        await page.goto(sub.billingUrl)
        await page.waitForLoadState('networkidle').catch(() => {})
        const text = await pageText(page)

        // A page mentioning a failed payment outranks one that says "active":
        // a lapsed account commonly still shows its old plan name.
        const failing =
          /payment (failed|declined|problem)|update your payment|past due|couldn'?t (renew|charge)|payment issue/i.test(
            text
          )
        const active = !failing && /active|next (billing|payment)|renews on|current plan/i.test(text)
        return { active, message: text.slice(0, 300) }
      } finally {
        await context.close()
      }
    },

    async charge(sub: Subscription, _card: VaultCard): Promise<ChargeResult> {
      const context = await browser.newContext()
      const page = await context.newPage()
      try {
        await page.goto(sub.billingUrl)
        await page.waitForLoadState('networkidle').catch(() => {})

        // Ask before concluding anything. A 3-D Secure step, a one-time code or
        // a CAPTCHA means the card was never judged, so reading the page as a
        // decline would teach the record a lie about a card that may be fine.
        const challenge = await page.detectChallenge().catch(() => null)
        if (challenge?.detected) {
          const kind = challenge.type ?? challenge.types[0] ?? 'three_ds'
          return {
            message: `Interrupted by a ${kind} step before the card was judged`,
            challenge: { kind },
          }
        }

        return { message: await pageText(page) }
      } catch (e) {
        // A proxy or network failure says nothing about the card either, and
        // must not be recorded as if it did.
        if (e instanceof SelfAgentPayError) {
          return { message: `Could not complete the attempt (${e.code})` }
        }
        throw e
      } finally {
        await context.close()
      }
    },
  }
}
