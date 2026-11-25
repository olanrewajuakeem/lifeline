/**
 * The decision, demonstrated without a browser.
 *
 * Three runs against a scripted merchant, replaying the situation this agent
 * was built from: a Verve card that Google will not take, a Mastercard that
 * runs out of money, and the discovery that the first two attempts were only
 * worth making once.
 *
 *   npx tsx src/demo.ts
 */
import { rank } from './compat.js'
import { recover, explain, type Checkout, type VaultCard } from './recover.js'
import { bySlug } from './subscriptions.js'

const verve: VaultCard = { id: 'card_verve', label: 'Verve' }
const mastercard: VaultCard = { id: 'card_mc', label: "friend's Mastercard" }
const cards = [verve, mastercard]

/** A merchant that behaves the way Google behaves towards a Nigerian domestic card. */
function scripted(replies: Record<string, string>, active = false): Checkout {
  return {
    async status() {
      return { active, message: active ? 'Subscription active' : 'Payment failed on 21 Nov' }
    },
    async charge(_sub, card) {
      return { message: replies[card.id] ?? 'Declined' }
    },
  }
}

const google = bySlug('google')!
const spotify = bySlug('spotify')!

console.log('\n=== 1. Google, first encounter: Verve is refused, Mastercard works ===\n')
console.log(
  explain(
    await recover(
      google,
      cards,
      scripted({
        card_verve: 'This card type is not supported for this purchase.',
        card_mc: 'Payment successful — subscription active',
      })
    ),
    google
  )
)

console.log('\n=== 2. Google again: Verve is not tried at all now ===\n')
console.log(
  '  card order for google:',
  rank('google', [verve.id, mastercard.id])
    .map((s) => s.cardId)
    .join(', ') || '(none left)'
)
console.log(
  explain(
    await recover(google, cards, scripted({ card_mc: 'Payment successful — subscription active' })),
    google
  )
)

console.log('\n=== 3. Spotify: the card is fine, the balance is not ===\n')
console.log(
  explain(
    await recover(
      spotify,
      cards,
      scripted({
        card_verve: 'Your card was declined due to insufficient funds.',
        card_mc: 'Payment successful',
      })
    ),
    spotify
  )
)

console.log(`
  The third run is the one that matters. A human sees "declined" and goes
  looking for another card. The agent reads "insufficient funds", knows Verve
  is accepted at Spotify, and stops — because the fix is money, not a different
  card. Trying the Mastercard there would have spent an attempt to learn
  nothing and left the holder thinking their best card had died.
`)
