/**
 * What the registry already knows about the sites we care about.
 *
 * Agent Vault keeps an open registry of how real merchant checkouts and
 * sign-ins behave, so an agent can follow a known path instead of improvising
 * selectors against a page it has never seen. Improvising is what this agent
 * was doing, and it is why it could not get past Spotify's email field.
 *
 * This prints what exists before we write another guess — and, where nothing
 * exists, tells us what is worth contributing back.
 *
 *   npm run recipes
 */
import { buyableMerchants, recipesForUrl } from '@agentvault/playwright'
import { SUBSCRIPTIONS } from './subscriptions.js'

console.log(`\n  Merchants the registry can already work with`)
console.log(`  ${'-'.repeat(48)}`)
try {
  const known = await buyableMerchants()
  if (known.length === 0) console.log('  (none reported)')
  for (const m of known.slice(0, 40)) {
    const r = m as unknown as Record<string, unknown>
    console.log(`  ${String(r.status ?? '?').padEnd(12)} ${String(r.merchant ?? r.host ?? r.id ?? '?')}`)
  }
} catch (e) {
  console.log(`  could not list: ${e instanceof Error ? e.message : e}`)
}

for (const sub of SUBSCRIPTIONS) {
  console.log(`\n  ${sub.name}`)
  for (const [what, url] of [
    ['login', sub.loginUrl],
    ['billing', sub.billingUrl],
  ] as const) {
    try {
      const found = await recipesForUrl(url)
      const rows = Array.isArray(found) ? found : []
      console.log(`    ${what.padEnd(8)} ${rows.length} recipe(s)`)
      for (const r of rows.slice(0, 4)) {
        const rec = r as unknown as Record<string, unknown>
        console.log(`      ${String(rec.status ?? '?')} · ${String(rec.kind ?? rec.id ?? '')}`)
      }
    } catch (e) {
      console.log(`    ${what.padEnd(8)} lookup failed: ${e instanceof Error ? e.message : e}`)
    }
  }
}

console.log(`
  A site with no recipe is one this agent has to learn by running against it.
  What it learns is worth contributing back with submitRecipe(), which is the
  registry's whole point — and none of these are Nigerian-facing today.
`)
