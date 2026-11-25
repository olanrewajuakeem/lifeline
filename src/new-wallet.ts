/**
 * Generate this entry's agent wallet.
 *
 * The event requires each entry to have its own wallet, so this cannot reuse
 * the one from a previous hackathon however convenient that would be. The key
 * is printed once, here, and never leaves this machine: it goes into .env,
 * which was gitignored before any code existed.
 *
 *   npx tsx src/new-wallet.ts
 */
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

const key = generatePrivateKey()
const { address } = privateKeyToAccount(key)

console.log(`
  Agent wallet for this entry
  ---------------------------
  address      ${address}
  private key  ${key}

  1. Put the key in .env as:

       AGENT_PRIVATE_KEY=${key}

  2. Fund ${address} on Celo mainnet with:
       - a few dollars of USD₮ for browser sessions and inference
       - a little CELO for gas

  3. Never paste this key into a chat, an issue, or a screenshot.
     .env is gitignored; keep it that way.
`)
