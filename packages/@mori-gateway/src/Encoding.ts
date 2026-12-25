/**
 * How the gateway compresses what it sends.
 *
 * Browsers take Brotli over HTTPS and from this machine, and gzip everywhere.
 * {@link preferred} picks one from a request's `Accept-Encoding`, {@link encode}
 * compresses an answer the gateway holds, and {@link encoder} compresses one that
 * passes through, where each write leaves at once, so an event stream delivers every
 * event as its host sends it.
 *
 * @module
 */
import type * as NodeStream from "node:stream";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

/** A content encoding the gateway sends. */
export type Encoding = "br" | "gzip";

/** The smallest body worth compressing. A shorter one fits a packet as it is. */
export const minimum = 1024;

const { constants } = NodeZlib;

/**
 * A notebook's stream may last for hours and one page follows several, so the window is
 * small. On a stream of a megabyte it costs two percent of the size of the largest
 * window, and quality 4 takes about 10 milliseconds.
 */
const params = {
  [constants.BROTLI_PARAM_QUALITY]: 4,
  [constants.BROTLI_PARAM_LGWIN]: 18,
};

const brotli = NodeUtil.promisify(NodeZlib.brotliCompress);
const gzip = NodeUtil.promisify(NodeZlib.gzip);

/** The encoding a request accepts most, Brotli of two equals, or undefined for neither. */
export function preferred(header: string | undefined): Encoding | undefined {
  const weights = new Map<string, number>();

  for (const entry of (header ?? "").toLowerCase().split(",")) {
    const [name = "", ...parameters] = entry.split(";").map((part) => part.trim());
    const weight = parameters.find((parameter) => parameter.startsWith("q="));
    weights.set(name, weight === undefined ? 1 : Number(weight.slice(2)));
  }

  const weightOf = (encoding: Encoding) => {
    const weight = weights.get(encoding) ?? weights.get("*") ?? 0;
    return weight > 0 && weight <= 1 ? weight : 0;
  };
  const [br, gz] = [weightOf("br"), weightOf("gzip")];

  if (br === 0 && gz === 0) {
    return undefined;
  }
  return br >= gz ? "br" : "gzip";
}

/** Compresses a whole body. */
export const encode = (encoding: Encoding, body: Buffer): Promise<Buffer> =>
  encoding === "br" ? brotli(body, { params }) : gzip(body);

/** Compresses a body that arrives in parts, and lets each part out as it is written. */
export const encoder = (encoding: Encoding): NodeStream.Transform =>
  encoding === "br"
    ? NodeZlib.createBrotliCompress({ params, flush: constants.BROTLI_OPERATION_FLUSH })
    : NodeZlib.createGzip({ flush: constants.Z_SYNC_FLUSH });
