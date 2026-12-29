export function createRandomRegister(): Uint8Array {
  return Uint8Array.of(0xa5, 0, 0, 0, 0, 0, 0)
}

export function advanceRandomRegister(bytes: Uint8Array): void {
  let carry = ((bytes[0] ^ bytes[1]) >> 1) & 1
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]
    bytes[i] = (carry << 7) | (byte >> 1)
    carry = byte & 1
  }
}
