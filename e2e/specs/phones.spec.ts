import { expect, test } from '../fixtures';

test('a phone of a person is what the project says, as the page of the test is', async ({
  account,
  page,
  standalone,
  viewport,
}) => {
  const robin = await account('Robin');
  for (const each of [page, robin.page]) {
    await each.goto('/');
    const seen = await each.evaluate(() => ({
      standalone: window.matchMedia('(display-mode: standalone)').matches,
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    expect(seen).toEqual({ standalone, ...viewport });
  }
});
