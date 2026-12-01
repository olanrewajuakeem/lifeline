/**
 * Look at a page the way the agent sees it.
 *
 * Two blind iterations on Spotify's sign-in were enough: every guess about
 * markup costs a round trip through a real browser against a real site, and
 * guessing twice in a row means the loop is wrong, not the guess. This prints
 * the raw snapshot with selectors and the observation booleans, so the next
 * change is made against what is actually there.
 *
 *   npm run peek -- https://accounts.spotify.com/login
 */
import { openBrowser } from './vault.js'

const url = process.argv.slice(2).find((a) => !a.startsWith('--'))
if (!url) {
  console.error('\n  Usage: npm run peek -- <url>\n')
  process.exit(1)
}

const browser = await openBrowser()
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(url)
  await page.waitForLoadState('networkidle').catch(() => {})

  const seen = await page.observe()
  console.log(`\n  observe()`)
  console.log(`  ${'-'.repeat(40)}`)
  for (const [k, v] of Object.entries(seen)) {
    if (Array.isArray(v) ? v.length : v) console.log(`  ${k.padEnd(20)} ${JSON.stringify(v)}`)
  }

  console.log(`\n  snapshot({ selectors: true })`)
  console.log(`  ${'-'.repeat(40)}`)
  const tree = await page.snapshot({ depth: 40, selectors: true })
  // Printed whole and unparsed: the point is to see the real format, not my
  // idea of it.
  console.log(String(tree).split('\n').slice(0, 60).join('\n'))
} finally {
  await browser.close()
}
