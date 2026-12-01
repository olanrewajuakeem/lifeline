/**
 * Did that transaction actually carry the tag?
 *
 * This is the check that cannot be deferred. A mainnet transaction is credited
 * to this entry only if its calldata carries the ERC-8021 attribution suffix,
 * and there is **no backfill**: a transaction sent bare is lost to the entry
 * forever, and nothing anywhere reports an error when one goes out that way.
 * The failure is silent, permanent, and only visible if someone looks.
 *
 * So look — at the first one, before sending a second.
 *
 *   npm run verify -- 0x<hash>
 */
import { verifyTx } from '@celo/attribution-tags'
import { ATTRIBUTION_TAG, pub } from './wallet.js'
import type { Hex } from 'viem'

const hash = process.argv.slice(2).find((a) => a.startsWith('0x')) as Hex | undefined
if (!hash) {
  console.error('\n  Usage: npm run verify -- 0x<transaction hash>\n')
  process.exit(1)
}

const result = await verifyTx({ client: pub, hash })
const codes = result?.codes ?? []
const tagged = codes.includes(ATTRIBUTION_TAG)

console.log(`\n  ${hash}`)
console.log(`  expected  ${ATTRIBUTION_TAG}`)
console.log(`  found     ${codes.length ? codes.join(', ') : '(no attribution tag at all)'}`)
console.log(`  ${tagged ? '\n  Tagged correctly. Safe to keep sending.\n' : '\n  NOT TAGGED. Stop and fix the wiring before sending anything else —\n  this one can never be credited, and nor can any that follow it.\n'}`)

process.exit(tagged ? 0 : 1)
