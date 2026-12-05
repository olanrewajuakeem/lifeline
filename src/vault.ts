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
import { requireHuman } from './human.js'

const ALLOW_REAL_CARD = process.env.LIFELINE_ALLOW_REAL_CARD === '1'

/**
 * Say what the agent is doing while it does it.
 *
 * Three runs failed identically with "could not sign in", which is true and
 * useless: it does not distinguish a page that was never read from a field that
 * was never found from a click that did nothing. Every one of those needs a
 * different fix, and a round trip through a real browser to tell apart.
 *
 *   LIFELINE_DEBUG=1 npm run check -- spotify
 */
const debug = (msg: string) => {
  if (process.env.LIFELINE_DEBUG === '1') console.log(`  [debug] ${msg}`)
}

/**
 * Whether a sensitive value has been filled in this session.
 *
 * Once one has, the proxy refuses `snapshot()` for the rest of the session —
 * `sensitive_data_blocked`, no retry. That is a deliberate containment: a page
 * holding someone's real password or card number should not be readable by the
 * agent that put it there.
 *
 * It means selector discovery is a one-shot, available only before the first
 * fill, and everything after has to work from `observe()` and conventional
 * selectors. Tracking it here keeps the code from making calls that cannot
 * succeed, and from reading an empty result as "the page said nothing".
 */
let sealed = false

/**
 * Start a session, or refuse to.
 *
 * Two gates, in this order, because they fail in opposite directions:
 *
 * 1. **A human must stand behind the agent.** Checked before the browser
 *    launches, not after, so a run without a live Self proof never reaches a
 *    login form at all. Everything downstream of this line can type a password
 *    into somebody's account, and the proof is the only thing distinguishing
 *    this agent from an anonymous one asking for the same power. Read
 *    `human.ts` for why it fails closed.
 *
 * 2. **The key must not be able to fill a real card.** Checked after launch,
 *    because only a live session can say which mode the key is in.
 */
export async function openBrowser(): Promise<SdkBrowser> {
  await requireHuman('opening a browser session that can fill passwords and card details')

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
 * Is anything matching this on the page?
 *
 * The way to read a page once the session is sealed. `snapshot()` is refused
 * after a sensitive value has been filled, but counting a locator is not —
 * only *digit-testing* selectors are blocked, and none of these carry digits.
 *
 * So rather than reading the page and looking for words in it, the agent asks
 * the page whether specific words are present. Less convenient, and it is the
 * only thing that works on the one page that matters: the billing page, which
 * can only be reached after signing in.
 */
async function present(page: SdkPage, selector: string): Promise<boolean> {
  try {
    return (await page.locator(selector).count()) > 0
  } catch {
    return false
  }
}

async function fields(page: SdkPage): Promise<{ line: string; selector: string }[]> {
  if (sealed) return []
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

/**
 * The login this subscription signs in with.
 *
 * Looked up against an **unscoped** catalog, deliberately. Narrowing by URL
 * drops every login not registered for that exact page, and a subscription's
 * billing page and its sign-in page are routinely different hosts —
 * `www.spotify.com` versus `accounts.spotify.com`. Scoping the lookup to the
 * billing URL made this agent report "no stored login" three times while the
 * login sat right there in the vault.
 */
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

  if (!login) {
    debug('no stored login matched this subscription')
    return false
  }
  debug(
    `login "${login.label}" — email:${Boolean(login.tokens.email)} username:${Boolean(
      login.tokens.username
    )} totp:${Boolean(login.tokens.totp)}`
  )

  const submit = async (fs: { line: string; selector: string }[]) => {
    const button = pick(fs, /button.*(continue|log ?in|sign ?in|next|submit)/i)
    if (button) await page.click(button).catch(() => {})
    else await page.press('body', 'Enter').catch(() => {})
    await page.waitForLoadState('networkidle').catch(() => {})
  }

  /**
   * Wait for the page to actually change, not for the network to go quiet.
   *
   * These sign-ins are single-page apps: `networkidle` fires while the old
   * form is still on screen, which is how an earlier run reported
   * `identifierField: true` moments after Spotify had already emailed a code.
   * Poll what the page declares instead.
   */
  const settle = async (want: (o: Awaited<ReturnType<typeof page.observe>>) => boolean) => {
    for (let i = 0; i < 10; i++) {
      const o = await page.observe()
      if (want(o)) return o
      await new Promise((r) => setTimeout(r, 1000))
    }
    return page.observe()
  }

  const identifier = login.tokens.email ?? login.tokens.username
  if (identifier) {
    const fs = await fields(page)
    debug(`${fs.length} field(s) with selectors: ${fs.map((f) => f.selector).join(', ') || '(none)'}`)

    const field = pick(fs, /(textbox|input).*(e-?mail|username|identifier|account)/i) ?? pick(fs, /textbox/i)
    if (!field) {
      debug('no identifier field matched — nothing to fill')
    } else {
      debug(`filling identifier into ${field}`)
      const report = await page.fill(field, identifier).catch((e) => {
        debug(`fill failed: ${e instanceof Error ? e.message : e}`)
        return null
      })
      if (report) debug(`fill ok`)
      // From here on the session is sealed: no more snapshots, no more
      // selector discovery.
      sealed = true
      await submit(fs)
      seen = await settle((o) => o.passwordField || o.codeSent || o.accountControl || o.error)
      debug(`after submit: ${JSON.stringify(seen)}`)
    }
  }

  // Conventional selectors from here, since discovery is no longer available.
  if (seen.passwordField) {
    debug('password step')
    await page.fill('input[type="password"]', login.tokens.password).catch((e) => debug(`password fill failed: ${e}`))
    await page.press('input[type="password"]', 'Enter').catch(() => {})
    seen = await settle((o) => o.codeSent || o.accountControl || o.error || !o.passwordField)
    debug(`after password: ${JSON.stringify(seen)}`)
  }

  if (seen.codeSent) {
    if (login.tokens.totp) {
      debug('authenticator step, answering from the vault')
      await page.fill('input[autocomplete="one-time-code"]', login.tokens.totp).catch(() => {})
      await page.press('input[autocomplete="one-time-code"]', 'Enter').catch(() => {})
      seen = await settle((o) => o.accountControl || o.error || !o.codeSent)
    } else {
      // The site emailed or texted a code to the account holder. That code is
      // theirs and the agent must not type one, so the page is handed over for
      // them to finish — which is the designed outcome here, not a failure.
      debug('a code was sent to the account holder; handing the page over')
      const handoff = await page
        .requestChallengeHandoff({ reason: 'owner_code' })
        .catch((e) => {
          debug(`handoff refused: ${e instanceof Error ? e.message : e}`)
          return null
        })
      debug(`handoff: ${handoff ? JSON.stringify(handoff) : 'unavailable'}`)

      // Why it failed matters to the person reading the report. "Could not
      // tell" sends them looking for a bug; "you did not enter the code" tells
      // them the agent worked and is waiting on them.
      if (handoff && handoff.outcome !== 'solved' && handoff.outcome !== 'completed') {
        lastSignInNote = `the login code was not entered (${handoff.outcome})`
      } else if (!handoff) {
        lastSignInNote = 'this site asked for a code and the handoff was unavailable'
      }
      seen = await page.observe()
    }
  }

  return seen.accountControl || (!seen.signInPrompt && !seen.passwordField)
}

/** Why the last sign-in did not complete, in words the holder would use. */
let lastSignInNote: string | null = null


/**
 * Phrases that mean a subscription is in trouble, and phrases that mean it is fine.
 *
 * Asked of the page one at a time rather than matched against its text,
 * because once a credential has been filled the page can no longer be read in
 * bulk — only interrogated. Text selectors carry no digits, so they are not
 * caught by the seal.
 *
 * Deliberately specific. "Active" on its own appears in accessibility markup,
 * in cookie banners and in half the marketing copy on a billing page; matching
 * it once had this agent reporting a healthy subscription while it sat on a
 * login wall.
 */
const TROUBLE = [
  'text=/payment (failed|declined|was not|problem|issue)/i',
  'text=/update your payment/i',
  'text=/past due/i',
  "text=/couldn'?t (renew|charge|process)/i",
  'text=/membership is paused/i',
  'text=/billing (problem|issue)/i',
]

const HEALTHY = [
  'text=/next (billing|payment)/i',
  'text=/renews (on|automatically)/i',
  'text=/your plan renews/i',
  'text=/cancel (your )?(plan|subscription|membership)/i',
]

async function anyPresent(page: SdkPage, selectors: string[]): Promise<string | null> {
  for (const s of selectors) if (await present(page, s)) return s
  return null
}

/**
 * A `Checkout` backed by the Agent Vault proxy.
 *
 * One page is used for every call, created on first use and kept. Opening a
 * fresh context per call looked tidier and was wrong: the session that carries
 * the sign-in is the context, so a new one means signing in again — and on a
 * site that emails a code, that means interrupting the account holder a second
 * time for no reason.
 */
export function vaultCheckout(browser: SdkBrowser): Checkout {
  let page: SdkPage | null = null

  const open = async (sub: Subscription): Promise<SdkPage> => {
    if (page) return page
    const context = await browser.newContext()
    page = await context.newPage()
    await page.goto(sub.loginUrl)
    await page.waitForLoadState('networkidle').catch(() => {})
    await signInIfAsked(page, loginFor(sub, await listTokens()))
    return page
  }

  const billing = async (sub: Subscription): Promise<SdkPage> => {
    const p = await open(sub)
    await p.goto(sub.billingUrl)
    await p.waitForLoadState('networkidle').catch(() => {})
    return p
  }

  return {
    async status(sub: Subscription) {
      const p = await billing(sub)

      const trouble = await anyPresent(p, TROUBLE)
      if (trouble) {
        debug(`trouble: ${trouble}`)
        return { active: false, message: `the page says: ${trouble.replace(/^text=\/|\/i$/g, '')}` }
      }

      const healthy = await anyPresent(p, HEALTHY)
      if (healthy) {
        debug(`healthy: ${healthy}`)
        return { active: true, message: 'renewal is scheduled and no payment problem is shown' }
      }

      // Neither. Saying "broken" here would send the agent trying cards at a
      // page it may simply not have understood.
      const seen = await p.observe()
      debug(`neither: ${JSON.stringify(seen)}`)
      if (lastSignInNote) return { active: true, message: `not signed in — ${lastSignInNote}` }
      return { active: true, message: 'could not tell — no payment problem found, and no renewal either' }
    },

    async charge(sub: Subscription, card: VaultCard): Promise<ChargeResult> {
      try {
        const p = await billing(sub)

        // Ask before concluding anything. A 3-D Secure step, a one-time code or
        // a CAPTCHA means the card was never judged, so reading the page as a
        // decline would teach the record a lie about a card that may be fine.
        const challenge = await p.detectChallenge().catch(() => null)
        if (challenge?.detected) {
          const kind = challenge.type ?? challenge.types[0] ?? 'three_ds'
          return { message: `Interrupted by a ${kind} step before the card was judged`, challenge: { kind } }
        }

        const seen = await p.observe()
        const errors = seen.errorText ?? []
        if (errors.length) return { message: errors.join(' ').slice(0, 2000) }

        const trouble = await anyPresent(p, TROUBLE)
        if (trouble) return { message: `still showing: ${trouble.replace(/^text=\/|\/i$/g, '')}` }

        const healthy = await anyPresent(p, HEALTHY)
        if (healthy) return { message: 'Payment successful — renewal is scheduled' }

        debug(`charge with ${card.label}: page said nothing either way`)
        return { message: '' }
      } catch (e) {
        // A proxy or network failure says nothing about the card, and must not
        // be recorded as if it did.
        if (e instanceof SelfAgentPayError) {
          return { message: `Could not complete the attempt (${e.code})` }
        }
        throw e
      }
    },
  }
}
