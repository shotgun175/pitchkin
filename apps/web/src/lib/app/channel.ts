/** The name on which the tabs of one phone talk. */
export const CHANNEL = 'pitchkin';

/** What one tab tells the others: that somebody came, or that everything is being deleted. */
export type Told = { t: 'who' } | { t: 'wipe' };
