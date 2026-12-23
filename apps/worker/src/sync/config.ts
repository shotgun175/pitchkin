import { HOT_STATEMENTS } from '@pitchkin/db';
import { isObject, type SyncConfig } from '@pitchkin/engine';
import { sha256 } from '../auth/keys';
import type { Config } from '../env';
import { toB64url } from '../ports/b64';
import type { Ctx } from '../route';

/** How long an isolate keeps what it read of the notice, in milliseconds. */
const NOTICE_MS = 60_000;

/** A notice of the owner to everyone. */
type Notice = {
  id: string;
  level: string;
  created: number;
  expires: number;
  /** Its text by language. */
  text: Record<string, unknown>;
};

/** The notice as this isolate last read it. */
let kept: { at: number; notice: Notice | null } | null = null;

/** The first 16 characters of the hash of a text, by which a phone sees that it changed. */
const short = async (text: string): Promise<string> => toB64url(await sha256(text)).slice(0, 16);

/** The fingerprint of the public key that notices are signed for. */
export function vapidFingerprint(cfg: Config): Promise<string> {
  return short(cfg.vapidPublicKey);
}

/** Reads a stored notice. One that is not whole counts as none: it must never stop a sync. */
function parseNotice(text: string): Notice | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  const { id, level, created, expires, text: byLanguage } = value;
  if (typeof id !== 'string' || typeof level !== 'string' || !isObject(byLanguage)) return null;
  if (typeof created !== 'number' || typeof expires !== 'number') return null;
  return { id, level, created, expires, text: byLanguage };
}

/** The notice, read at most once a minute. */
async function currentNotice({ deps, now }: Ctx): Promise<Notice | null> {
  if (kept === null || now - kept.at >= NOTICE_MS || now < kept.at) {
    const rows = await deps.db.all<{ value: string }>(HOT_STATEMENTS.metaRead, '["notice"]');
    kept = { at: now, notice: rows[0] ? parseNotice(rows[0].value) : null };
  }
  const { notice } = kept;
  return notice !== null && notice.expires > now ? notice : null;
}

/** The text of a notice for a language, for the language without its region, or in English. */
function textFor({ text }: Notice, locale: string | null): string | null {
  const wanted = locale ?? 'en';
  for (const language of [wanted, wanted.split('-')[0] ?? '', 'en'])
    if (Object.hasOwn(text, language) && typeof text[language] === 'string') return text[language];
  return null;
}

/** The settings a sync brings. */
export async function configPart(ctx: Ctx): Promise<SyncConfig> {
  const { env } = ctx.deps;
  const { subscriptionEndpoint = null, locale = null } = ctx.session ?? {};
  const fp = await vapidFingerprint(env);
  const notice = await currentNotice(ctx);
  const text = notice === null ? null : textFor(notice, locale);
  return {
    vapid: { key: env.vapidPublicKey, fp },
    push: {
      fp,
      subscribed: subscriptionEndpoint !== null,
      ep: subscriptionEndpoint === null ? null : await short(subscriptionEndpoint),
    },
    min_version: env.minClientVersion,
    notices:
      notice === null || text === null
        ? []
        : [{ id: notice.id, code: notice.level, since: notice.created, text }],
  };
}
