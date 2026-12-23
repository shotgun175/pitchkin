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

/** What a device's own syncs name it by. */
export function deviceTag(deviceId: string): Promise<string> {
  return short(`me:${deviceId}`);
}
