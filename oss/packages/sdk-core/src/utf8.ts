/**
 * UTF-8 byte length of a string, the unit body limits and the beacon quota count.
 * Counts without encoding, so measuring a large body allocates nothing.
 *
 * This module must stay dependency-free: the offload worker imports it, and
 * anything imported here ships in the worker bundle too.
 */
export function utf8Length(text: string): number {
  let bytes = text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      bytes += 1; // each half of a surrogate pair: 4 bytes per pair
    } else if (code >= 0x800) {
      bytes += 2;
    } else if (code >= 0x80) {
      bytes += 1;
    }
  }
  return bytes;
}
