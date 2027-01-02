import { expect as strict } from '@playwright/test';

/**
 * Waits up to twenty seconds for what a server, a file or the store of the phone brings. The computer of the
 * tests may hold all three at once: it was measured to answer neither a request nor a write to its disk for up
 * to seven seconds, several times in a row. In the WebKit of these tests every request to the database of the
 * phone also takes a tick of the clock of Windows, about 15 ms, and a group takes hundreds. A sign-out may wait
 * eight seconds for its answer by itself. How fast the app is, timing.spec.ts measures.
 */
export const expect = strict.configure({ timeout: 20_000 });
