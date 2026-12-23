import { utcDay } from '../day';
import type { Config } from '../env';
import { errorLine, type Logger } from './logger';
import { systemSend, UpstreamError, type Send } from './upstream';

/** What Cloudflare itself counted for an account in a day. */
export type DayTotals = { requests: number; rowsRead: number; rowsWritten: number };

/** Cloudflare's own numbers, which its limits go by. */
export interface Analytics {
  /**
   * The totals of the UTC day of a time. 'auth' when the token is refused, 'failed' when they cannot be
   * had, and 'off' without a token.
   */
  today(now: number): Promise<DayTotals | 'auth' | 'failed' | 'off'>;
}

/** How long the service may take, in milliseconds. */
const TIMEOUT_MS = 10_000;
/** What the service calls a token that may not do this. */
const REFUSED: ReadonlySet<unknown> = new Set(['authz', 'authn']);

/** The limits are the account's, so everything it runs counts, not this Worker alone. */
const QUERY = `query ($account: string!, $day: Date!, $from: Time!, $to: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      d1: d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date_geq: $day, date_leq: $day }) {
        sum { rowsRead rowsWritten }
      }
      workers: workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $from, datetime_leq: $to }) {
        sum { requests }
      }
    }
  }
}`;

/** The parts of the answer that are read; it comes from outside, so any may be missing. */
type Sums = { sum?: Record<string, unknown> }[] | null | undefined;
type Answer = {
  data?: { viewer?: { accounts?: { d1?: Sums; workers?: Sums }[] } } | null;
  errors?: { extensions?: { code?: unknown } }[] | null;
} | null;

/** Adds up one figure of a list. Whatever is not a number of things makes it NaN. */
function total(list: Sums, name: string): number {
  if (!Array.isArray(list)) return Number.NaN;
  let sum = 0;
  for (const each of list) {
    const value = each.sum?.[name];
    sum += Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : Number.NaN;
  }
  return sum;
}

/** The totals in an answer, or why there are none. */
function read(answer: Answer): DayTotals | 'auth' | 'failed' {
  const errors = answer?.errors ?? [];
  if (errors.some(({ extensions }) => REFUSED.has(extensions?.code))) return 'auth';
  const account = answer?.data?.viewer?.accounts?.[0];
  if (errors.length > 0 || account === undefined) return 'failed';
  const totals = {
    requests: total(account.workers, 'requests'),
    rowsRead: total(account.d1, 'rowsRead'),
    rowsWritten: total(account.d1, 'rowsWritten'),
  };
  // The run that asks is a request itself, so a day without any is an answer that says nothing.
  const said = Object.values(totals).every(Number.isSafeInteger) && totals.requests > 0;
  return said ? totals : 'failed';
}

/** Cloudflare's analytics API. Neither its words nor the token ever reach the log. */
export function cloudflareAnalytics(
  { cfAccountId, cfAnalyticsToken }: Config,
  log: Logger,
  send: Send = systemSend,
): Analytics {
  const ask = async (now: number): Promise<DayTotals | 'auth' | 'failed'> => {
    const day = utcDay(now);
    const variables = {
      account: cfAccountId,
      day,
      from: `${day}T00:00:00.000Z`,
      to: new Date(now).toISOString(),
    };
    const response = await send('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfAnalyticsToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables }),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) return 'auth';
    return response.status === 200 ? read((await response.json()) as Answer) : 'failed';
  };
  return {
    today: async (now) => {
      if (cfAnalyticsToken === '' || cfAccountId === '') return 'off';
      const answer = await ask(now).catch(() => 'failed' as const);
      if (answer === 'failed') log.error(errorLine('', new UpstreamError('analytics_failed')));
      return answer;
    },
  };
}
