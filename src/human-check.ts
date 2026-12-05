/**
 * Run the gate on its own and print what it found.
 *
 * This is the one-command version of the check in `human.ts`, for a judge who
 * wants to see the decision without driving a browser, and for the owner after
 * refreshing a lapsed proof. It reads Celo mainnet and writes nothing.
 *
 *   npm run human
 *
 * Exits non-zero when the agent would be refused, so it is also the thing to
 * run before a demo.
 */
import { checkHuman, AGENT_ID, REGISTRY } from './human.js'
import { account } from './wallet.js'

const result = await checkHuman(true)

console.log(`
  Self Agent ID gate
  ------------------
  agent id     ${AGENT_ID}
  registry     ${REGISTRY}
  wallet       ${account.address}
`)

if (result.ok) {
  console.log(`  verdict      ALLOWED`)
  console.log(`  owner        ${result.owner} (same address that signs transactions)`)
  console.log(`  proof        live, expires ${result.expiresAt.toISOString().slice(0, 10)} (${result.daysLeft} days)`)
  console.log(`  this human   ${result.agentsForThisHuman} agent(s) registered`)
  console.log(`
  The agent may open a browser session and may spend from its wallet.
`)
} else {
  console.log(`  verdict      REFUSED`)
  console.log(`  reason       ${result.reason}`)
  console.log(`  detail       ${result.detail}`)
  console.log(`
  No browser session will start and no payment will be made.
`)
  process.exit(1)
}
