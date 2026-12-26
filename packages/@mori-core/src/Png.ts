/**
 * Encodes pixels that an engine drew as a PNG image.
 *
 * @example
 * ```ts
 * import * as Png from "@mori/core/Png";
 *
 * const red = Png.encode(1, 1, new Uint8Array([255, 0, 0, 255]));
 * ```
 *
 * @module
 */
import * as NodeZlib from "node:zlib";

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;

  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xed_b8_83_20 ^ (value >>> 1) : value >>> 1;
  }

  return value >>> 0;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xff_ff_ff_ff;

  for (const byte of bytes) {
    crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

function chunk(type: string, data: Uint8Array) {
  const out = Buffer.alloc(12 + data.length);

  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);

  return out;
}

/**
 * Encodes `columns` by `rows` RGBA pixels, row by row, as a PNG.
 *
 * `level` is zlib's, from 1 for speed to 9 for size.
 */
export function encode(
  columns: number,
  rows: number,
  pixels: Uint8Array,
  level = NodeZlib.constants.Z_DEFAULT_COMPRESSION,
): Buffer {
  const stride = columns * 4;

  if (pixels.length !== stride * rows) {
    throw new RangeError("The pixels do not fill the raster");
  }
  const scanlines = Buffer.alloc((stride + 1) * rows);

  for (let row = 0; row < rows; row++) {
    scanlines.set(
      pixels.subarray(row * stride, (row + 1) * stride),
      row * (stride + 1) + 1,
    );
  }
  const header = Buffer.alloc(13);

  header.writeUInt32BE(columns, 0);
  header.writeUInt32BE(rows, 4);
  header.set([8, 6, 0, 0, 0], 8);

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(scanlines, { level })),
    chunk("IEND", new Uint8Array()),
  ]);
}
