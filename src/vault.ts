/**
 * The bridge between the decision and the browser.
 *
 * `recover.ts` decides which card to try and why. This file drives the page.
 * They are separate so the decision can be read and argued with without anyone
 * having to think about selectors.
 *
 * Nothing here ever sees a card number or a password. The SDK fills *mock
 * tokens* — opaque strings standing in for real values — and the Agent Vault
 * proxy substitutes the real thing inside its own browser at the moment the
 * merchant's form receives it. That is why this product can exist at all.
 */
import {
  chromium,
  listTokens,
  SelfAgentPayError,
  type SdkBrowser,
  type SdkPage,
  type TokenCatalog,
  type TokenCatalogLogin,
} from '@agentvault/playwright'
import type { Checkout, ChargeResult, VaultCard } from './recover.js'
import type { Subscription } from './subscriptions.js'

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
 * The catalog has no id and the mock number token is per-session, so neither
 * can key a record meant to outlive the run. Brand plus last four is stable,
 * readable in a log a human checks, and discloses nothing on its own.
 */
export const cardKey = (brand: string, last4: string) => `${brand}-${last4}`.toLowerCase().replace(/\s+/g, '')

export async function cards(url?: string): Promise<VaultCard[]> {
  const catalog: TokenCatalog = await listTokens(url ? { url } : undefined)
  return catalog.cards.map((c) => ({
    id: cardKey(c.brand, c.last4),
    label: c.nickname ?? `${c.brand} ••${c.last4}`,
  }))
}

/**
 * Read the page as prose.
 *
 * `snapshot()` returns an accessibility tree, and its bracketed attributes are
 * a trap: `[active]` is a widget state, not a subscription status, and matching
 * it once made this agent report a healthy subscription while it was sitting on
 * a login wall. Every `[...]` is stripped before any matching happens.
 */
async function pageText(page: SdkPage): Promise<string> {
  try {
    const tree = await page.snapshot({ depth: 30 })
    const raw = typeof tree === 'string' ? tree : JSON.stringify(tree)
    return raw
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 6000)
  } catch {
    return ''
  }
}

/**
 * The fields on the page, with the selector each one actually takes.
 *
 * `snapshot({ selectors: true })` appends the selector a fill would use to
 * every field ref. That turns form-filling from "guess what Spotify calls its
 * email input" into "ask the page", which is the only version that survives
 * contact with a second merchant — and the registry has no recipe for any of
 * the sites this agent cares about, so there is no shortcut to borrow.
 */
async function fields(page: SdkPage): Promise<{ line: string; selector: string }[]> {
  const tree = String(await page.snapshot({ depth: 40, selectors: true }))
  const lines = tree.split('\n')

  // The selectors are not inline. They arrive as a footer keyed by ref:
  //
  //     - textbox "Email" [ref=e18]
  //     ...
  //     # Field selectors for fill_checkout (a fill refuses a ref; use these instead):
  //     #   e18: selector #username
  //
  // So it is a two-part lookup, and the footer is authoritative: a fill given a
  // ref is refused outright.
  const selectorFor = new Map<string, string>()
  for (const line of lines) {
    const m = line.match(/^#\s*(e\d+):\s*selector\s+(.+?)\s*$/)
    if (m) selectorFor.set(m[1]!, m[2]!)
  }

  const out: { line: string; selector: string }[] = []
  for (const line of lines) {
    if (line.startsWith('#')) continue
    const ref = line.match(/\[ref=(e\d+)\]/)?.[1]
    const selector = ref && selectorFor.get(ref)
    if (selector) out.push({ line: line.trim(), selector })
  }
  return out
}

/** The first field whose description matches, or undefined when the page has none. */
const pick = (fs: { line: string; selector: string }[], want: RegExp) => fs.find((f) => want.test(f.line))?.selector

/** The login this subscription signs in with, matched by host rather than by name alone. */
function loginFor(sub: Subscription, catalog: TokenCatalog): TokenCatalogLogin | undefined {
  const host = (() => {
    try {
      return new URL(sub.loginUrl).hostname
    } catch {
      return ''
    }
  })()

  return catalog.logins?.find(
    (l) =>
      l.label === sub.loginLabel ||
      (l.website && host.endsWith(l.website)) ||
      l.extraWebsites?.some((w) => w === host)
  )
}

/**
 * Sign in, if the page is asking.
 *
 * `observe()` is the authority on whether a sign-in is wanted — it reports the
 * fields the page *declares*, rather than leaving us to guess from text that
 * might be a cookie banner. Email-first pages, which Spotify is, show the
 * identifier alone and only reveal the password after a continue.
 *
 * Returns whether the page now looks signed in.
 */
async function signInIfAsked(page: SdkPage, login: TokenCatalogLogin | undefined): Promise<boolean> {
  let seen = await page.observe()
  if (!seen.signInPrompt && !seen.identifierField && !seen.passwordField) return true
  if (!login) return false

  const submit = async (fs: { line: string; selector: string }[]) => {
    const button = pick(fs, /button.*(continue|log ?in|sign ?in|next|submit)/i)
    if (button) await page.click(button).catch(() => {})
    else await page.press('body', 'Enter').catch(() => {})
    await page.waitForLoadState('networkidle').catch(() => {})
  }

  const identifier = login.tokens.email ?? login.tokens.username
  if (identifier) {
    const fs = await fields(page)
    const field = pick(fs, /(textbox|input).*(e-?mail|username|identifier|account)/i) ?? pick(fs, /textbox/i)
    if (field) {
      await page.fill(field, identifier).catch(() => {})
      await submit(fs)
    }
  }

  // Email-first pages only reveal the password after the identifier is
  // accepted, so the page is re-read rather than assumed.
  seen = await page.observe()
  if (seen.passwordField) {
    const fs = await fields(page)
    const field = pick(fs, /password/i)
    if (field) {
      await page.fill(field, login.tokens.password).catch(() => {})
      await submit(fs)
    }
  }

  // An authenticator step is answered from the vault when the login has one,
  // and handed back to the holder when it does not — never guessed at.
  seen = await page.observe()
  if (seen.codeSent && login.tokens.totp) {
    const fs = await fields(page)
    const field = pick(fs, /(one-?time|otp|code|verification)/i)
    if (field) {
      await page.fill(field, login.tokens.totp).catch(() => {})
      await submit(fs)
    }
    seen = await page.observe()
  }

  return seen.accountControl || (!seen.signInPrompt && !seen.passwordField)
}

export function vaultCheckout(browser: SdkBrowser): Checkout {
  return {
    async status(sub: Subscription) {
      const context = await browser.newContext()
      const page = await context.newPage()
      try {
        const catalog = await listTokens({ url: sub.billingUrl })
        await page.goto(sub.loginUrl)
        await page.waitForLoadState('networkidle').catch(() => {})

        const signedIn = await signInIfAsked(page, loginFor(sub, catalog))
        if (!signedIn) {
          // Not knowing is not the same as being broken. Saying "needs
          // attention" here would send the agent trying cards at a page it
          // never even reached.
          return { active: true, message: 'Could not sign in — cannot tell whether this is active' }
        }

        await page.goto(sub.billingUrl)
        await page.waitForLoadState('networkidle').catch(() => {})

        const seen = await page.observe()
        const text = await pageText(page)
        const said = [...(seen.errorText ?? []), text].join(' ')

        const failing =
          /payment (failed|declined|problem|issue)|update your payment|past due|couldn'?t (renew|charge)|renew your/i.test(
            said
          )
        const healthy = /next (billing|payment) (date|on)|renews on|your plan renews|current plan/i.test(said)

        return { active: !failing && healthy, message: said.slice(0, 300) }
      } finally {
        await context.close()
      }
    },

    async charge(sub: Subscription, _card: VaultCard): Promise<ChargeResult> {
      const context = await browser.newContext()
      const page = await context.newPage()
      try {
        const catalog = await listTokens({ url: sub.billingUrl })
        await page.goto(sub.loginUrl)
        await page.waitForLoadState('networkidle').catch(() => {})
        await signInIfAsked(page, loginFor(sub, catalog))

        await page.goto(sub.billingUrl)
        await page.waitForLoadState('networkidle').catch(() => {})

        // Ask before concluding anything. A 3-D Secure step, a one-time code or
        // a CAPTCHA means the card was never judged, so reading the page as a
        // decline would teach the record a lie about a card that may be fine.
        const challenge = await page.detectChallenge().catch(() => null)
        if (challenge?.detected) {
          const kind = challenge.type ?? challenge.types[0] ?? 'three_ds'
          return { message: `Interrupted by a ${kind} step before the card was judged`, challenge: { kind } }
        }

        const seen = await page.observe()
        const text = await pageText(page)
        return { message: [...(seen.errorText ?? []), text].join(' ').slice(0, 2000) }
      } catch (e) {
        // A proxy or network failure says nothing about the card, and must not
        // be recorded as if it did.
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
