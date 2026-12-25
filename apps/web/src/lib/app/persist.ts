// What is on the phone and not on the server yet must not go because the phone is short of room.
import type { SettingsStore } from '../db/settings';

/**
 * Asks the browser once to keep what the app stores. Some browsers ask the person, so it waits until there is
 * something to keep, and a no is not asked about again.
 */
export async function askToKeep(
  settings: Pick<SettingsStore, 'all' | 'set'>,
  storage: Partial<Pick<StorageManager, 'persist'>> | undefined = navigator.storage,
): Promise<void> {
  if (storage?.persist === undefined || (await settings.all()).keepAsked) return;
  await settings.set({ keepAsked: true });
  await storage.persist();
}
