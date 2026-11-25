/**
 * Give this agent an identity a stranger can check.
 *
 * Lifeline signs into people's accounts and puts cards into checkout forms.
 * That is exactly the capability you would not hand to an anonymous requester,
 * so "a real, unique human stands behind this agent" is not a badge here — it
 * is the control that makes the rest defensible.
 *
 * Self's registry implements ERC-8004 with a Proof-of-Human extension, so one
 * registration produces the agent wallet, the ERC-8004 agent id and the Self
 * Agent ID together, all on the same address. Registering them separately would
 * leave three identities with nothing tying them to each other.
 *
 * `wallet-free` mode: Self generates the agent's EVM key and the agent's own
 * address owns the soulbound NFT. The key is exported once, here, and becomes
 * AGENT_PRIVATE_KEY — the same address that later sends every tagged
 * transaction.
 *
 *   npx tsx src/self-register.ts            testnet, needs a MOCK passport
 *   npx tsx src/self-register.ts --mainnet  the real thing, needs a REAL passport
 *
 * Do the testnet run first. Testnet accepts mock passports only and a real one
 * fails outright, so the rehearsal costs nothing and cannot spoil the real
 * attempt.
 */
import { requestRegistration } from '@selfxyz/agent-sdk'

const mainnet = process.argv.includes('--mainnet')
const network = mainnet ? 'mainnet' : 'testnet'

console.log(`
  Registering a Lifeline agent on ${network.toUpperCase()}

  ${
    mainnet
      ? 'Scan with your REAL passport in the Self app.'
      : 'Scan with a MOCK passport (Self app > Settings > Manage ID documents > Generate Mock Document).\n  A real passport will be rejected on testnet.'
  }
`)

const session = await requestRegistration({ mode: 'wallet-free', network })

console.log(`  Open this on the phone with the Self app, or scan it:\n`)
console.log(`    ${session.scanUrl}\n`)
console.log(`  Waiting for the scan...\n`)

const { agentId } = await session.waitForCompletion()
const privateKey = await session.exportKey()

// The key is exported once and re-exportable for only thirty minutes after the
// session completes, so it is printed here rather than held in memory and lost.
console.log(`
  Registered.

  network      ${network}
  agentId      ${agentId}

  Put this in .env as the agent's key — it is the address that will send every
  tagged transaction, hold the ERC-8004 identity, and carry the human proof:

    AGENT_PRIVATE_KEY=${privateKey}

  Then run: npm run whoami

  The key can be re-exported for about 30 minutes and never again. Save it now.
`)
