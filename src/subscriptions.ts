/**
 * The subscriptions this agent keeps alive.
 *
 * Deliberately a file rather than a database. One person's subscriptions are a
 * list of about a dozen things that changes a few times a year, and a config
 * file can be read, diffed and reviewed by the person whose money it spends —
 * which a row in Postgres cannot.
 *
 * `merchant` is the key the compatibility record is written against, so it has
 * to stay stable: rename it and the agent forgets which cards work here.
 */
export interface Subscription {
  /** Stable key, also used in the compatibility log. Never rename casually. */
  merchant: string
  name: string
  /** Where the agent signs in. */
  loginUrl: string
  /** The page that states whether the subscription is active and lets a card be changed. */
  billingUrl: string
  /**
   * The label of the stored login in Agent Vault. The agent asks the vault for
   * a token under this label; it never sees the password behind it.
   */
  loginLabel: string
  /** What it costs, for the receipt and for sanity-checking the amount at checkout. */
  amount?: { value: number; currency: string }
  /** Free text: what the holder loses when this lapses. Used in the report, not the logic. */
  matters?: string
}

/**
 * The starting set.
 *
 * Spotify first because it is the one most likely to fail this week on a
 * Nigerian card, which makes it the only one that can be demonstrated with a
 * real failure rather than a simulated one inside the hackathon window.
 *
 * Google is here because it is the honest limit of what this agent can do: it
 * refuses Verve outright, and no amount of retrying changes that. The right
 * behaviour is to recognise the refusal, stop burning attempts on it, and say
 * so — which is a feature, not a shortfall.
 */
export const SUBSCRIPTIONS: Subscription[] = [
  {
    merchant: 'spotify',
    name: 'Spotify Premium',
    loginUrl: 'https://accounts.spotify.com/login',
    billingUrl: 'https://www.spotify.com/account/subscription/',
    loginLabel: 'spotify',
    matters: 'Music stops mid-month and the playlists go read-only.',
  },
  {
    merchant: 'netflix',
    name: 'Netflix',
    loginUrl: 'https://www.netflix.com/login',
    billingUrl: 'https://www.netflix.com/YourAccount',
    loginLabel: 'netflix',
    matters: 'Account is held for a short grace period, then the profiles go.',
  },
  {
    merchant: 'google',
    name: 'Google One / YouTube Premium',
    loginUrl: 'https://accounts.google.com',
    billingUrl: 'https://pay.google.com/gp/w/u/0/home/subscriptions',
    loginLabel: 'google',
    matters:
      'Storage over quota stops syncing and Gmail eventually stops receiving. Refuses Verve outright, so this is the case where the agent should stop rather than keep trying.',
  },
]

export const bySlug = (merchant: string): Subscription | undefined =>
  SUBSCRIPTIONS.find((s) => s.merchant === merchant)
