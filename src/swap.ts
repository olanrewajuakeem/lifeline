/**
 * Turn gas into working capital.
 *
 * The agent pays for browser sessions and inference in USD₮, and holds CELO
 * only to pay for its own transactions. Converting the surplus is the first
 * thing it does with its own money, and — not incidentally — its first tagged
 * transaction on mainnet.
 *
 * Every transaction here goes through the wallet in `wallet.ts`, so the
 * attribution suffix is applied by construction rather than remembered at the
 * call site. Verify the first one before sending a second: an untagged
 * transaction can never be credited later.
 *
 *   npm run swap              quote 50 CELO, send nothing
 *   npm run swap -- --send    do it
 *   npm run swap -- --send 20 a different amount
 */
import { erc20Abi, formatUnits, parseAbi, parseUnits, type Address } from 'viem'
import { account, pub, wallet } from './wallet.js'

const ROUTER = '0x5615CDAb10dc425a742d643d949a7F474C01abc4' as Address // Uniswap SwapRouter02
const QUOTER = '0x82825d0554fA07f7FC52Ab63c961F330fdEFa8E8' as Address // QuoterV2
const CELO = '0x471EcE3750Da237f93B8E339c536989b8978a438' as Address
const USDT = '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e' as Address

/** The 0.01% tier, which holds about 64,000 USD₮. The others are nearly empty. */
const FEE = 100

/** Dollar stablecoin out of a liquid pool at this size should move nothing. */
const SLIPPAGE_BPS = 100n

const quoterAbi = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160, uint32, uint256)',
])
const routerAbi = parseAbi([
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96)) payable returns (uint256)',
])

const send = process.argv.includes('--send')
const amountArg = process.argv[process.argv.indexOf('--send') + 1]
const human = send && amountArg && !amountArg.startsWith('--') ? amountArg : '50'
const amountIn = parseUnits(human, 18)

const held = await pub.readContract({
  address: CELO,
  abi: erc20Abi,
  functionName: 'balanceOf',
  args: [account.address],
})
if (held < amountIn) throw new Error(`holding ${formatUnits(held, 18)} CELO, need ${human}`)

const { result } = await pub.simulateContract({
  address: QUOTER,
  abi: quoterAbi,
  functionName: 'quoteExactInputSingle',
  args: [{ tokenIn: CELO, tokenOut: USDT, amountIn, fee: FEE, sqrtPriceLimitX96: 0n }],
})
const quoted = result[0] as bigint
const minOut = (quoted * (10_000n - SLIPPAGE_BPS)) / 10_000n

console.log(`\n  ${human} CELO -> ${formatUnits(quoted, 6)} USD₮`)
console.log(`  worst accepted ${formatUnits(minOut, 6)} USD₮`)

if (!send) {
  console.log(`\n  Quote only. Nothing sent. Re-run with --send.\n`)
  process.exit(0)
}

// Approve exactly this swap. A standing allowance on a router is a permanent
// claim on the agent's balance for no benefit, since it swaps rarely.
const allowance = await pub.readContract({
  address: CELO,
  abi: erc20Abi,
  functionName: 'allowance',
  args: [account.address, ROUTER],
})
if (allowance < amountIn) {
  console.log(`\n  approving`)
  const hash = await wallet.writeContract({ address: CELO, abi: erc20Abi, functionName: 'approve', args: [ROUTER, amountIn] })
  await pub.waitForTransactionReceipt({ hash })
  console.log(`  approved ${hash}`)
}

console.log(`  swapping`)
const hash = await wallet.writeContract({
  address: ROUTER,
  abi: routerAbi,
  functionName: 'exactInputSingle',
  args: [
    {
      tokenIn: CELO,
      tokenOut: USDT,
      fee: FEE,
      recipient: account.address,
      amountIn,
      amountOutMinimum: minOut,
      sqrtPriceLimitX96: 0n,
    },
  ],
})
const receipt = await pub.waitForTransactionReceipt({ hash })

// Read the balance back, allowing for the node being a beat behind.
//
// Pinning the read to the receipt's block looks like the careful thing to do
// and is not: Forno refuses it with `block is out of range`, because the node
// answering may not hold that block yet. Retrying against latest handles the
// same lag without asking for a block nobody promised to keep — and the swap
// itself has already settled either way, so this is reporting, not logic.
async function balanceAfter(): Promise<bigint> {
  for (let i = 0; ; i++) {
    const v = await pub.readContract({
      address: USDT,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [account.address],
    })
    if (v > 0n || i >= 5) return v
    await new Promise((r) => setTimeout(r, 1500))
  }
}
const after = await balanceAfter()

console.log(`\n  ${receipt.status}  ${hash}`)
console.log(`  now holding ${formatUnits(after, 6)} USD₮`)
console.log(`\n  Verify this carried the tag before sending anything else:`)
console.log(`    npm run verify -- ${hash}\n`)
