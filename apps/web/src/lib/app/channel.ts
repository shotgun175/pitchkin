/** The name on which the tabs of one phone talk. */
export const CHANNEL = 'pitchkin';

/** Why everything is deleted: somebody signs out in another tab, or the phone was signed out from elsewhere. */
export type WhyWiped = 'other_tab' | 'revoked';

/**
 * What one tab tells the others: that somebody came, or that everything is being deleted. The marker says which
 * sign-out that is part of; a phone that has no room has none.
 */
export type Told = { t: 'who' } | { t: 'wipe'; why: WhyWiped; mark: string | null };
