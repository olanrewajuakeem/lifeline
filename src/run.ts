/**
 * Check every subscription, and fix what has broken.
 *
 * This is the whole product from the outside: one command, and either nothing
 * is wrong or something was put right. Everything interesting happens in
 * `recover.ts`; this file exists to open a browser, ask the vault which cards
 * exist, and say in plain words what happened.
 *
 *   npm run check                 every subscription
 *   npm run check -- spotify      one of them
 *   npm run check -- --dry        decide, but never touch a merchant
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { recover, explain, type Checkout, type VaultCard } from './recover.js'
import { SUBSCRIPTIONS, bySlug, type Subscription } from './subscriptions.js'
import { cards, openBrowser, vaultCheckout } from './vault.js'
import { judge, spentOnJudgement } from './judge.js'

const RUNS = '.cache/runs.jsonl'

const args = process.argv.slice(2)
const dry = args.includes('--dry')
const only = args.find((a) => !a.startsWith('--'))

const targets: Subscription[] = only
  ? [bySlug(only)].filter((s): s is Subscription => Boolean(s))
  : SUBSCRIPTIONS

if (targets.length === 0) {
  console.error(`\n  No subscription called "${only}". Known: ${SUBSCRIPTIONS.map((s) => s.merchant).join(', ')}\n`)
  process.exit(1)
}

/**
 * A checkout that decides but never acts.
 *
 * Useful far beyond debugging: it shows the holder which card the agent *would*
 * reach for and why, without anyone's card being touched. Trust in something
 * that spends your money is built by letting it explain itself first.
 */
const dryCheckout: Checkout = {
  async status(sub) {
    return { active: false, message: `(dry run) assuming ${sub.name} needs attention` }
  },
  async charge(_sub, card) {
    return { message: `(dry run) would have tried ${card.label}` }
  },
}

async function main() {
  const browser = dry ? null : await openBrowser()

  try {
    const available: VaultCard[] = dry
      ? [
          { id: 'verve-0000', label: 'Verve (dry run)' },
          { id: 'mastercard-0000', label: 'Mastercard (dry run)' },
        ]
      : await cards()

    if (available.length === 0) {
      console.error('\n  No cards in the vault. Add one at app.agentvault.io before running this.\n')
      process.exit(1)
    }

    console.log(`\n  ${available.length} card(s): ${available.map((c) => c.label).join(', ')}`)
    if (dry) console.log('  DRY RUN — no merchant will be contacted.\n')
    else console.log('')

    const checkout = dry ? dryCheckout : vaultCheckout(browser!)

    // A dry run remembers nothing: its outcomes are invented, and the record
    // is the one thing in here that must stay true.
    const remember = dry ? () => {} : undefined
    // A dry run buys nothing either: spending real money to rehearse would be
    // a strange way to reassure someone about an agent that spends their money.
    const ask = dry ? undefined : judge

    for (const sub of targets) {
      const result = await recover(sub, available, checkout, remember, ask)
      console.log(explain(result, sub))
      console.log('')

      if (!dry) {
        try {
          mkdirSync('.cache', { recursive: true })
          appendFileSync(RUNS, JSON.stringify(result) + '\n')
        } catch {
          // A lost run record costs the report, not the recovery.
        }
      }
    }
    const paid = spentOnJudgement()
    if (paid > 0) console.log(`  paid $${paid.toFixed(2)} on Celo for readings the agent could not make itself\n`)
  } finally {
    await browser?.close()
  }
}

main().catch((e) => {
  console.error(`\n  ${e instanceof Error ? e.message : e}\n`)
  process.exit(1)
})
