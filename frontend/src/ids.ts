/**
 * ULIDs for objects the author creates.
 *
 * Ids are minted in the browser, not asked for. The reason is the plan tree:
 * the outline creates a node and puts the caret in it in the same tick (and
 * ~~`ensureChildAndDrill`~~ did, before the 2026-10-06 outline replaced the
 * cards): `insertPlanNode` hands its id straight back to the caller. Waiting on a
 * round trip for those would turn a synchronous drill-down into a flicker.
 * The server's job is the other half — reject a malformed id, reject one that
 * already exists.
 *
 * ULID rather than a counter because the old `n${seq}` scheme seeded its
 * counter from the loaded work's length, so two sessions editing the same
 * package would mint the same id for different nodes. ULID rather than a
 * dependency because it is this file.
 */

/** Crockford base32: no I, L, O or U, so an id can be read aloud. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TIME_CHARS = 10;
const RANDOM_CHARS = 16;

function randomBytes(count: number): Uint8Array {
  const bytes = new Uint8Array(count);
  const source = globalThis.crypto;
  if (source !== undefined && "getRandomValues" in source) {
    source.getRandomValues(bytes);
    return bytes;
  }
  for (let index = 0; index < count; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

/** 256 is a whole number of 32s, so masking the low 5 bits stays uniform. */
function randomDigits(): number[] {
  return Array.from(randomBytes(RANDOM_CHARS), (byte) => byte & 31);
}

function encodeTime(milliseconds: number): string {
  let remaining = milliseconds;
  let encoded = "";
  for (let index = 0; index < TIME_CHARS; index += 1) {
    encoded = ALPHABET[remaining % 32] + encoded;
    remaining = Math.floor(remaining / 32);
  }
  return encoded;
}

let lastMilliseconds = -1;
let lastDigits: number[] = [];

/**
 * Within one millisecond the random half is incremented rather than redrawn,
 * so a burst of ids created in a single tick still sorts in creation order.
 * That is the ULID spec's monotonic factory; it matters here because several
 * nodes can be inserted before React ever paints.
 *
 * A clock moving backwards is treated as the same millisecond. If the random
 * half overflows, advance the timestamp rather than redrawing: both cases
 * preserve the strict ordering promised by a monotonic factory.
 */
function nextParts(milliseconds: number): { milliseconds: number; digits: number[] } {
  const effectiveMilliseconds = Math.max(milliseconds, lastMilliseconds);
  if (effectiveMilliseconds !== lastMilliseconds) {
    lastMilliseconds = effectiveMilliseconds;
    lastDigits = randomDigits();
    return { milliseconds: effectiveMilliseconds, digits: lastDigits };
  }
  const digits = [...lastDigits];
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    if (digits[index] < 31) {
      digits[index] += 1;
      lastDigits = digits;
      return { milliseconds: effectiveMilliseconds, digits };
    }
    digits[index] = 0;
  }
  lastMilliseconds = effectiveMilliseconds + 1;
  lastDigits = digits;
  return { milliseconds: lastMilliseconds, digits };
}

export function ulid(now: number = Date.now()): string {
  const next = nextParts(now);
  return (
    encodeTime(next.milliseconds) +
    next.digits.map((digit) => ALPHABET[digit]).join("")
  );
}

const ULID_PATTERN = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** The server enforces this too; having it here keeps a bad id out of a write. */
export function isUlid(value: string): boolean {
  return ULID_PATTERN.test(value);
}
