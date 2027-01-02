/**
 * IPS (International Patch System) applier: parses the `PATCH`/`EOF` record
 * stream and applies literal and RLE records to a copy of a ROM image.
 *
 * IPS offsets are absolute file offsets (including the 16-byte iNES header),
 * so a patch applies to the raw `.nes` bytes before `parseInesRom` splits
 * PRG/CHR. Records that would write past the end of the ROM are rejected
 * rather than growing the image, keeping the result a valid fixed-size
 * NROM image.
 */

const IPS_HEADER_SIZE = 5
const IPS_EOF_SIZE = 3
const IPS_OFFSET_SIZE = 3
const IPS_SIZE_SIZE = 2
const IPS_RLE_COUNT_SIZE = 2
const IPS_RLE_VALUE_SIZE = 1

export function isIpsContent(bytes: Uint8Array): boolean {
  return bytes.length >= IPS_HEADER_SIZE
    && bytes[0] === 0x50 // 'P'
    && bytes[1] === 0x41 // 'A'
    && bytes[2] === 0x54 // 'T'
    && bytes[3] === 0x43 // 'C'
    && bytes[4] === 0x48 // 'H'
}

function readBigEndian(bytes: Uint8Array, offset: number, size: number): number {
  let value = 0
  for (let i = 0; i < size; i++) value = (value << 8) | bytes[offset + i]
  return value
}

function requireBytes(bytes: Uint8Array, offset: number, size: number, what: string): void {
  if (offset + size > bytes.length) {
    throw new Error(`Truncated IPS patch: expected ${what} at offset ${offset}, but the patch ends at ${bytes.length}.`)
  }
}

function requireRomRange(rom: Uint8Array, offset: number, length: number): void {
  if (offset + length > rom.length) {
    throw new Error(
      `IPS patch record at offset ${offset} writes ${length} byte(s) past the end of the ${rom.length}-byte ROM.`,
    )
  }
}

/**
 * Returns a patched copy of `romBytes`; the input is never mutated. Throws on
 * a missing `PATCH`/`EOF` marker, truncated records, or out-of-range writes.
 */
export function applyIpsPatch(romBytes: Uint8Array, patchBytes: Uint8Array): Uint8Array {
  if (!isIpsContent(patchBytes)) {
    throw new Error('Invalid IPS patch: missing PATCH header.')
  }

  const patched = romBytes.slice()
  let pos = IPS_HEADER_SIZE
  while (true) {
    if (pos + IPS_EOF_SIZE <= patchBytes.length
      && patchBytes[pos] === 0x45 // 'E'
      && patchBytes[pos + 1] === 0x4f // 'O'
      && patchBytes[pos + 2] === 0x46 // 'F'
    ) {
      return patched
    }
    requireBytes(patchBytes, pos, IPS_OFFSET_SIZE + IPS_SIZE_SIZE, 'record header')
    const offset = readBigEndian(patchBytes, pos, IPS_OFFSET_SIZE)
    pos += IPS_OFFSET_SIZE
    const size = readBigEndian(patchBytes, pos, IPS_SIZE_SIZE)
    pos += IPS_SIZE_SIZE
    if (size === 0) {
      requireBytes(patchBytes, pos, IPS_RLE_COUNT_SIZE + IPS_RLE_VALUE_SIZE, 'RLE record')
      const count = readBigEndian(patchBytes, pos, IPS_RLE_COUNT_SIZE)
      pos += IPS_RLE_COUNT_SIZE
      const value = patchBytes[pos]
      pos += IPS_RLE_VALUE_SIZE
      requireRomRange(patched, offset, count)
      patched.fill(value, offset, offset + count)
    } else {
      requireBytes(patchBytes, pos, size, 'record data')
      requireRomRange(patched, offset, size)
      patched.set(patchBytes.subarray(pos, pos + size), offset)
      pos += size
    }
  }
}
