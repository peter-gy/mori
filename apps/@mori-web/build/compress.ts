/**
 * Writes a Brotli and a gzip copy beside every text file of the build, which the gateway
 * sends as they are.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import type * as Vite from "vite-plus";

const brotli = NodeUtil.promisify(NodeZlib.brotliCompress);
const gzip = NodeUtil.promisify(NodeZlib.gzip);

const text = new Set([".html", ".js", ".css", ".svg", ".json", ".txt"]);

/** Shorter files fit a packet as they are. */
const minimum = 1024;

/** Compresses the files of a build once they are written. */
export const compress: Vite.Plugin = {
  name: "mori-compress",
  apply: "build",
  writeBundle: {
    order: "post",
    sequential: true,
    async handler({ dir }, bundle) {
      if (dir === undefined) {
        return;
      }
      await Promise.all(
        Object.keys(bundle)
          .filter((name) => text.has(NodePath.extname(name)))
          .map(async (name) => {
            const path = NodePath.join(dir, name);
            const body = await NodeFs.readFile(path);
            if (body.length < minimum) {
              return;
            }
            const [br, gz] = await Promise.all([
              brotli(body, {
                params: {
                  // The highest quality takes twice as long for two percent.
                  [NodeZlib.constants.BROTLI_PARAM_QUALITY]: 10,
                  [NodeZlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
                },
              }),
              gzip(body, { level: 9 }),
            ]);
            await Promise.all([
              NodeFs.writeFile(`${path}.br`, br),
              NodeFs.writeFile(`${path}.gz`, gz),
            ]);
          }),
      );
    },
  },
};
