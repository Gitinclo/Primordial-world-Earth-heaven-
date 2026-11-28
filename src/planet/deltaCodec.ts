/**
 * Deterministic "VRVD" v1 binary delta codec (3 bytes per modified voxel).
 * Matches the C++ / Drizzle ORM wire format:
 *   [0..3]: ASCII 'V','R','V','D'
 *   [4..5]: uint16 version = 1 (little-endian)
 *   [6..7]: uint16 entryCount (0..4096)
 *   [8..]:  entryCount sorted pairs of [uint16 localIdx, uint8 blockId]
 */

export const VRVD_MAGIC = [0x56, 0x52, 0x56, 0x44] as const;
export const VRVD_VERSION = 1;

export function serializeChunkDelta(chunkEdits: Map<number, number>): Uint8Array {
  const entries = Array.from(chunkEdits.entries()).sort((a, b) => a[0] - b[0]);
  const count = Math.min(entries.length, 4096);
  const out = new Uint8Array(8 + count * 3);

  out[0] = VRVD_MAGIC[0];
  out[1] = VRVD_MAGIC[1];
  out[2] = VRVD_MAGIC[2];
  out[3] = VRVD_MAGIC[3];
  out[4] = VRVD_VERSION & 0xff;
  out[5] = (VRVD_VERSION >>> 8) & 0xff;
  out[6] = count & 0xff;
  out[7] = (count >>> 8) & 0xff;

  for (let i = 0; i < count; i++) {
    const [idx, blockId] = entries[i];
    const off = 8 + i * 3;
    out[off] = idx & 0xff;
    out[off + 1] = (idx >>> 8) & 0xff;
    out[off + 2] = blockId & 0xff;
  }
  return out;
}

export function deserializeChunkDelta(bytes: Uint8Array): Map<number, number> | null {
  if (bytes.byteLength < 8) return null;
  if (
    bytes[0] !== VRVD_MAGIC[0] ||
    bytes[1] !== VRVD_MAGIC[1] ||
    bytes[2] !== VRVD_MAGIC[2] ||
    bytes[3] !== VRVD_MAGIC[3]
  ) {
    return null;
  }

  const version = bytes[4] | (bytes[5] << 8);
  const count = bytes[6] | (bytes[7] << 8);
  if (version !== VRVD_VERSION || bytes.byteLength !== 8 + count * 3) {
    return null;
  }

  const map = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const off = 8 + i * 3;
    const idx = bytes[off] | (bytes[off + 1] << 8);
    const blockId = bytes[off + 2];
    map.set(idx, blockId);
  }
  return map;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}
