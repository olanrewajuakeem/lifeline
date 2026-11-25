/**
 * What this agent is, and whether it can act yet.
 *
 * Run it after funding the wallet and before anything else. It answers the
 * three questions that silently break an entry: is the wallet funded, is the
 * attribution tag the one Loops issued, and has the first transaction actually
 * carried it.
 *
 *   npm run whoami
 */
import { erc20Abi, formatUnits, type Address } from 'viem'
import { account, pub, ATTRIBUTION_TAG } from './wallet.js'

const USDT = '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e' as Address

const celoBalance = await pub.getBalance({ address: account.address })
const usdt = await pub.readContract({
  address: USDT,
  abi: erc20Abi,
  functionName: 'balanceOf',
  args: [account.address],
})
const sent = await pub.getTransactionCount({ address: account.address })

console.log(`
  Lifeline agent
  --------------
  address        ${account.address}
  attribution    ${ATTRIBUTION_TAG}
  CELO (gas)     ${Number(formatUnits(celoBalance, 18)).toFixed(4)}
  USD₮           ${Number(formatUnits(usdt, 6)).toFixed(6)}
  txs sent       ${sent}
`)

if (celoBalance === 0n) console.log('  ! no CELO: every transaction will fail on gas\n')
if (usdt === 0n) console.log('  ! no USD₮: the agent cannot pay for browser time or inference\n')
if (sent > 0) {
  console.log('  This wallet has already sent transactions. Verify the FIRST one carried')
  console.log('  the tag — an untagged transaction can never be credited later.\n')
}
