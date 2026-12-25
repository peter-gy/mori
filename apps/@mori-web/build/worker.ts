import type * as Vite from "vite-plus";

/**
 * Fails the build when a file of a worker imports the worker's entry.
 *
 * WebKit runs the entry again for such an import, so every message would get two
 * answers, each from a state of its own.
 */
const once: Vite.Plugin = {
  name: "mori-worker-once",
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      const entry =
        file.type === "chunk" &&
        [...file.imports, ...file.dynamicImports].find((name) => {
          const imported = bundle[name];
          return imported?.type === "chunk" && imported.isEntry;
        });
      if (typeof entry === "string") {
        this.error(`${file.fileName} imports the worker's entry ${entry}.`);
      }
    }
  },
};

/** The highlighter's worker, which loads each grammar as a file of its own. */
export const worker = {
  format: "es",
  plugins: () => [once],
  rolldownOptions: {
    // Otherwise the bundler puts what files share, its own helpers included, in the entry.
    experimental: { chunkOptimization: { mergeCommonChunks: false } },
  },
} satisfies Vite.UserConfig["worker"];
