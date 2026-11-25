/**
 * The one place a transaction can leave this agent.
 *
 * Every mainnet transaction is credited to this entry only if its calldata
 * carries the ERC-8021 attribution tag, and **there is no backfill**: an
 * untagged transaction can never be claimed later, and nothing anywhere reports
 * an error when one goes out bare. The failure is silent and permanent.
 *
 * So the tag is not applied per call site. It is applied here, once, by
 * extending the wallet client itself — and no other module in this repo is
 * allowed to construct a wallet client or sign a transaction. If you are
 * reading this because you want to send something from somewhere else: don't.
 * Import `wallet` from here instead, and the suffix comes with it.
 *
 * The tag below belongs to this entry and this event. It is issued by Loops at
 * enrolment, not derived from the repo name, and a tag from another hackathon
 * credits nothing here.
 */
import { createPublicClient, createWalletClient, http, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { celo } from 'viem/chains'
import { withAttribution } from '@celo/attribution-tags'

/** Issued by Loops for this entry, 2026-11-24. Never derive or reuse one. */
export const ATTRIBUTION_TAG = 'celo_ac9ec3fe5605'

const RPC = process.env.CELO_RPC ?? 'https://forno.celo.org'

/**
 * Read the key without ever letting it reach a log line or an error message.
 *
 * A thrown error carrying the key would end up in a terminal, a CI log, or a
 * screenshot in a submission. The checks below say what is wrong with the key
 * and never quote it.
 */
function parseKey(raw: string | undefined): Hex {
  if (raw === undefined || raw.trim() === '') {
    throw new Error('AGENT_PRIVATE_KEY is not set. Run `npm run new-wallet` and put it in .env')
  }
  const k = raw.trim().replace(/^['"]|['"]$/g, '')
  const withPrefix = k.startsWith('0x') ? k : `0x${k}`
  if (!/^0x[0-9a-fA-F]{64}$/.test(withPrefix)) {
    throw new Error('AGENT_PRIVATE_KEY is not a 32-byte hex key (expected 64 hex characters)')
  }
  return withPrefix as Hex
}

export const account = privateKeyToAccount(parseKey(process.env.AGENT_PRIVATE_KEY))

export const pub = createPublicClient({ chain: celo, transport: http(RPC) })

/**
 * The tagged wallet. `withAttribution` appends the suffix to the calldata of
 * every sendTransaction and writeContract made through this client, so a call
 * site cannot forget it by omission.
 */
export const wallet = createWalletClient({
  account,
  chain: celo,
  transport: http(RPC),
}).extend(withAttribution(ATTRIBUTION_TAG))
