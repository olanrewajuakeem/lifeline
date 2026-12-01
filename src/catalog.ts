/**
 * What this API key can actually see.
 *
 * The agent can only use what the catalog hands it, so when something is
 * missing the question is always "missing from the vault, or withheld from this
 * key?" — and those have completely different fixes. This prints the answer.
 *
 * Nothing sensitive is printed: card numbers in the catalog are already mock
 * tokens, and even those are shown only as a count.
 *
 *   npm run catalog
 *   npm run catalog -- https://www.spotify.com/account/subscription/
 */
import { listTokens } from '@agentvault/playwright'

const url = process.argv.slice(2).find((a) => !a.startsWith('--'))

const catalog = await listTokens(url ? { url } : undefined)

console.log(`\n  Catalog${url ? ` for ${url}` : ' (unscoped)'}`)
console.log(`  ${'-'.repeat(40)}`)
console.log(`  userId      ${catalog.userId ?? '(none)'}`)

console.log(`  identities  ${catalog.identity?.length ?? 0}`)
console.log(`  addresses   ${catalog.addresses?.length ?? 0}`)

console.log(`\n  cards       ${catalog.cards?.length ?? 0}`)
for (const c of catalog.cards ?? []) {
  console.log(`    ${c.nickname ?? '(unnamed)'}  ${c.brand} ••${c.last4}  exp ${c.expiryMonth}/${c.expiryYear}`)
}

console.log(`\n  logins      ${catalog.logins?.length ?? 0}`)
for (const l of catalog.logins ?? []) {
  const rec = l as unknown as Record<string, unknown>
  console.log(`    ${String(rec.label ?? rec.site ?? rec.host ?? '(unlabelled)')}`)
}

// Present when a wallet payment was refused for scope reasons, and says what to
// change. Worth surfacing: it is the difference between "no wallet" and "this
// key may not use it".
const note = (catalog as unknown as Record<string, unknown>).walletNote
if (note) console.log(`\n  walletNote  ${String(note)}`)

if ((catalog.cards?.length ?? 0) === 0) {
  console.log(`
  No cards. One of:
    - the card was added but no agent card was created from it
      (dashboard > Agent cards > Create agent card, pick the funding card)
    - this key's Cards access is "Only selected" and this card was not selected
    - the card was never saved
`)
}
