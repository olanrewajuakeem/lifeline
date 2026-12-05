/**
 * The check that decides whether this agent is allowed to act at all.
 *
 * Lifeline signs into other people's accounts and puts card details into
 * checkout forms. That is the one capability nobody should grant an anonymous
 * requester, so "a real, unique person stands behind this agent" cannot be a
 * badge on a submission page — it has to be a condition the code enforces
 * before the sensitive step happens.
 *
 * So this module is a gate, not a lookup. `requireHuman()` is called in exactly
 * two places, and both of them are places where something irreversible would
 * otherwise begin:
 *
 *   - `openBrowser()` in vault.ts, before a vault session exists, so no
 *     credential and no card can be filled without a live proof.
 *   - `judge()` in judge.ts, before money leaves the wallet.
 *
 * It reads Self's registry on Celo mainnet directly. Not the public query API:
 * an API answer is a claim by a server, and the thing being decided here is
 * whether to type someone's password into a form. The registry is the record.
 *
 * **It fails closed.** An RPC timeout, a reverted read, a chain reorg — any
 * outcome other than a clear yes refuses the session. That is the opposite of
 * convenient, and it is the only defensible direction: the failure mode of
 * failing open is a card going into a checkout on behalf of nobody.
 *
 * There is deliberately no override flag. A gate with a bypass is a log line.
 *
 *   npm run human     print the check and exit
 */
import { getAddress, type Address } from 'viem'
import { account, pub } from './wallet.js'

/**
 * Self's agent registry on Celo mainnet. It implements ERC-8004 with the
 * Proof-of-Human extension, which is why one registration produced the agent
 * wallet, the ERC-8004 agent id and the Self Agent ID on the same address.
 */
export const REGISTRY = '0xaC3DF9ABf80d0F5c020C06B04Cced27763355944' as Address

/** This agent's id, issued by the registration in `self-register.ts`. */
export const AGENT_ID = BigInt(process.env.SELF_AGENT_ID ?? '217')

/**
 * Only the reads this gate needs. Deliberately not the SDK's full ABI: a gate
 * should be readable in one screen, and every entry here is a question the
 * decision below actually asks.
 */
const ABI = [
  {
    type: 'function',
    name: 'ownerOf',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ type: 'address' }],
  },
  {
    type: 'function',
    name: 'hasHumanProof',
    stateMutability: 'view',
    inputs: [{ name: 'agentId', type: 'uint256' }],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'isProofFresh',
    stateMutability: 'view',
    inputs: [{ name: 'agentId', type: 'uint256' }],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'proofExpiresAt',
    stateMutability: 'view',
    inputs: [{ name: 'agentId', type: 'uint256' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'getProofProvider',
    stateMutability: 'view',
    inputs: [{ name: 'agentId', type: 'uint256' }],
    outputs: [{ type: 'address' }],
  },
  {
    type: 'function',
    name: 'selfProofProvider',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'address' }],
  },
  {
    type: 'function',
    name: 'getHumanNullifier',
    stateMutability: 'view',
    inputs: [{ name: 'agentId', type: 'uint256' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'getAgentCountForHuman',
    stateMutability: 'view',
    inputs: [{ name: 'nullifier', type: 'uint256' }],
    outputs: [{ type: 'uint256' }],
  },
] as const

/** Why a session was refused. Each one is a different thing being wrong. */
export type Refusal =
  | 'not_registered' // nothing owns this agent id
  | 'not_our_identity' // registered, but to a different address than the signing wallet
  | 'no_proof' // an agent id with no human proof behind it
  | 'proof_expired' // there was a proof; it has lapsed and must be refreshed
  | 'untrusted_provider' // the proof came from a provider that is not Self's
  | 'unreadable' // the registry could not be read — fail closed

export type HumanCheck =
  | {
      ok: true
      agentId: bigint
      /** The address the proof is bound to; the same one that signs transactions. */
      owner: Address
      expiresAt: Date
      daysLeft: number
      /** How many agents this same person has registered. One person, countable. */
      agentsForThisHuman: bigint
    }
  | { ok: false; reason: Refusal; detail: string }

const MESSAGES: Record<Refusal, string> = {
  not_registered: 'no agent is registered under this id on Celo mainnet',
  not_our_identity: 'the registered identity belongs to a different address than the signing wallet',
  no_proof: 'the agent is registered but carries no human proof',
  proof_expired: 'the human proof has expired and needs refreshing in the Self app',
  untrusted_provider: 'the human proof came from a provider that is not Self',
  unreadable: 'the registry could not be read, so the proof could not be confirmed',
}

/**
 * Cached for the life of the process. A single run may gate several steps and
 * re-reading the registry for each one adds latency without adding safety: the
 * proof cannot lapse mid-run, and if it somehow did, the next run catches it.
 */
let cached: HumanCheck | undefined

/** Read the registry and decide. Never throws. */
export async function checkHuman(fresh = false): Promise<HumanCheck> {
  if (cached && !fresh) return cached
  cached = await read()
  return cached
}

async function read(): Promise<HumanCheck> {
  const call = <T>(functionName: string, args: readonly unknown[] = [AGENT_ID]) =>
    pub.readContract({ address: REGISTRY, abi: ABI, functionName, args } as never) as Promise<T>

  // ownerOf reverts for an unminted id, which is how "not registered" arrives.
  let owner: Address
  try {
    owner = getAddress(await call<Address>('ownerOf'))
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    // A revert means the id is unminted. Anything else means the chain was
    // unreachable, and the two must not be conflated: one is a settled fact,
    // the other is ignorance, and ignorance has to refuse too.
    const unminted = /revert|nonexistent|invalid token|ERC721/i.test(message)
    return unminted
      ? { ok: false, reason: 'not_registered', detail: MESSAGES.not_registered }
      : { ok: false, reason: 'unreadable', detail: `${MESSAGES.unreadable} (${message.split('\n')[0]})` }
  }

  if (owner !== getAddress(account.address)) {
    return {
      ok: false,
      reason: 'not_our_identity',
      detail: `${MESSAGES.not_our_identity}: agent ${AGENT_ID} is owned by ${owner}, this wallet is ${account.address}`,
    }
  }

  try {
    const [hasProof, isFresh, expiresAt, provider, selfProvider] = await Promise.all([
      call<boolean>('hasHumanProof'),
      call<boolean>('isProofFresh'),
      call<bigint>('proofExpiresAt'),
      call<Address>('getProofProvider'),
      call<Address>('selfProofProvider', []),
    ])

    if (!hasProof) return { ok: false, reason: 'no_proof', detail: MESSAGES.no_proof }

    if (!isFresh) {
      const when = expiresAt === 0n ? 'unknown' : new Date(Number(expiresAt) * 1000).toISOString().slice(0, 10)
      return { ok: false, reason: 'proof_expired', detail: `${MESSAGES.proof_expired} (expired ${when})` }
    }

    // A human proof is only worth as much as whoever attested it. An agent id
    // can carry a proof from an arbitrary provider contract, so "has a proof"
    // is not the question — "has a proof from the provider we trust" is.
    if (getAddress(provider) !== getAddress(selfProvider)) {
      return {
        ok: false,
        reason: 'untrusted_provider',
        detail: `${MESSAGES.untrusted_provider}: proof is from ${provider}, Self's provider is ${selfProvider}`,
      }
    }

    const nullifier = await call<bigint>('getHumanNullifier')
    const agentsForThisHuman = await call<bigint>('getAgentCountForHuman', [nullifier])

    const expiry = new Date(Number(expiresAt) * 1000)
    return {
      ok: true,
      agentId: AGENT_ID,
      owner,
      expiresAt: expiry,
      daysLeft: Math.floor((expiry.getTime() - Date.now()) / 86_400_000),
      agentsForThisHuman,
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return { ok: false, reason: 'unreadable', detail: `${MESSAGES.unreadable} (${message.split('\n')[0]})` }
  }
}

/**
 * The gate. Call it immediately before the thing that must not happen without
 * a human behind it, and let it throw.
 *
 * `what` names the step being refused, so the message says what did not happen
 * rather than that a check failed.
 */
export async function requireHuman(what: string): Promise<Extract<HumanCheck, { ok: true }>> {
  const result = await checkHuman()
  if (result.ok) return result

  throw new Error(
    [
      `Refused: ${what}.`,
      ``,
      `  This agent fills passwords and card details on real websites, so it does`,
      `  not act unless Self Agent ID shows a live human proof behind it.`,
      ``,
      `  agent id   ${AGENT_ID}`,
      `  registry   ${REGISTRY} (Celo mainnet)`,
      `  reason     ${result.reason} — ${result.detail}`,
      ``,
      result.reason === 'proof_expired'
        ? `  Refresh the proof in the Self app, then run: npm run human`
        : result.reason === 'unreadable'
          ? `  The chain was unreachable. This refuses rather than proceeding blind.`
          : `  Register with: npm run self-register -- --mainnet`,
      ``,
    ].join('\n')
  )
}
