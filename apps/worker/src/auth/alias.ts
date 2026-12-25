import type { Me } from '@pitchkin/engine';
import { toB64url } from '../ports/b64';
import { sha256 } from './keys';

/** The first 16 characters of the SHA-256 of a text. */
async function short(text: string): Promise<string> {
  return toB64url(await sha256(text)).slice(0, 16);
}

/** What the members of a group see in place of a device's id, different in every group. */
export function deviceAlias(groupId: string, deviceId: string): Promise<string> {
  return short(`${groupId}:${deviceId}`);
}

/** What the answers to a device name it by. */
export function deviceTag(deviceId: string): Promise<string> {
  return short(`me:${deviceId}`);
}

/** Who a device is, as its own answers say it. */
export const meOf = async (deviceId: string, account: string | null): Promise<Me> => ({
  account,
  tag: await deviceTag(deviceId),
});
