/**
 * Reads and writes the PNG images a render produces: their size, the bands a tall one
 * is cut into, and an encoding of raw pixels.
 *
 * @module
 */
import * as NodeZlib from "node:zlib";

/** The longest edge of an image, in device pixels, that a model reads without scaling it down. */
export const longEdge = 1568;

/**
 * The band of `total` device rows an image shows from `offset`, at most {@link longEdge}
 * tall. `next` is a whole CSS pixel, so it rounds down: the next band repeats less than a
 * CSS pixel of this one and leaves no row out.
 */
export function cut(total: number, scale: number, offset: number) {
  const top = Math.min(Math.round(offset * scale), Math.max(0, total - 1));
  const height = Math.max(1, Math.min(longEdge, total - top));
  const clipped = top + height < total;
  return {
    top,
    height,
    clipped,
    next: clipped ? Math.floor((top + height) / scale) : null,
  };
}

/** An image's size in device pixels. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

const signature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** The size a PNG's header declares, or undefined for bytes that aren't a PNG. */
export function size(bytes: Uint8Array): Size | undefined {
  if (bytes.length < 24 || !signature.every((byte, index) => bytes[index] === byte)) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) {
    crc = crc & 1 ? 0xed_b8_83_20 ^ (crc >>> 1) : crc >>> 1;
  }
  return crc >>> 0;
});

const crc32 = (bytes: Uint8Array) => {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
};

const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};

/** Encodes RGBA pixels, four bytes a pixel row by row, as a PNG. */
export function encode(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let row = 0; row < height; row++) {
    raw.set(pixels.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  const parts = [
    signature,
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(raw, { level: 6 })),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The rows from `top` to `top + height` of RGBA pixels `width` wide. */
export const band = (pixels: Uint8Array, width: number, top: number, height: number) =>
  pixels.subarray(top * width * 4, (top + height) * width * 4);
