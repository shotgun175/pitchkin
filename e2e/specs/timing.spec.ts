import { appendFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { hasWorker } from '../queue';

// How long a slow phone takes to show the groups. It is a number to look at over time and no limit, because a
// computer of the tests is busy with other things as well: so it never fails a run.

test.skip(
  () => test.info().project.name !== 'iphone-chromium' || process.env['E2E_SCOPE'] !== 'full',
  'measured in one browser, and only in a full run',
);
test.setTimeout(180_000);

const GROUPS = 20;
const TIMES = 5;
/** The network that Chromium's own tools call Fast 3G, in milliseconds and bytes a second. */
const FAST_3G = { latency: 562.5, downloadThroughput: 180_000, uploadThroughput: 84_375 };

/** Loads the page again, and gives the time from then until the list of groups was there. */
async function firstRender(page: Page): Promise<number> {
  await page.reload({ timeout: 30_000 });
  const seen = await page.waitForFunction(
    () => performance.getEntriesByName('pk-groups')[0]?.startTime,
    undefined,
    // Without a limit of its own this would end the test, and so fail it.
    { timeout: 30_000 },
  );
  return (await seen.jsonValue()) ?? Number.NaN;
}

/** Measures it, and gives the time in the middle. */
async function measure(page: Page): Promise<number> {
  await page.goto('/');
  await expect(page.locator('main li')).toHaveCount(GROUPS, { timeout: 60_000 });
  await hasWorker(page);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await session.send('Network.enable');
  await session.send('Network.emulateNetworkConditions', { offline: false, ...FAST_3G });
  const times: number[] = [];
  while (times.length < TIMES) times.push(await firstRender(page));
  times.sort((a, b) => a - b);
  return times[Math.floor(TIMES / 2)] ?? Number.NaN;
}

test('the list of groups on a slow phone', async ({ account, group }) => {
  const work = async (): Promise<number> => {
    const ana = await account('Ana');
    for (let n = 1; n <= GROUPS; n += 1)
      await group(ana, { name: `Trip ${n}`, seats: ['Bo', 'Cleo'] });
    return measure(ana.page);
  };
  const said = await work().then(
    (ms) => `${Math.round(ms)} ms (the middle one of ${TIMES})`,
    (error: unknown) => `not measured: ${String(error).split('\n')[0]}`,
  );
  const line = `First render of ${GROUPS} groups, processor 4 times slower, Fast 3G: ${said}`;
  test.info().annotations.push({ type: 'timing', description: line });
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined) appendFileSync(summary, `${line}\n`);
});
