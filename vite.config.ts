import * as NodePath from "node:path";
import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import stylex from "@stylexjs/unplugin/vite";
import * as Vite from "vite-plus";
import { Sequencer } from "./scripts/shard.ts";

const workspaceRoot = NodePath.resolve(import.meta.dirname);

const roots = ["apps", "packages", "examples", "scripts"];
const tests = (suffix: string) => roots.map((root) => `${root}/**/*${suffix}`);
const integration = tests(".integration.test.ts");
const browser = tests(".browser.test.ts");

// A test file's suffix names the heaviest boundary it crosses. `*.test.ts` stays in
// process, `*.integration.test.ts` starts engines, worker runtimes, HTTP listeners or
// processes, and `*.browser.test.ts` drives Chromium against live hosts. Every case
// must pass on its first attempt, so no project retries. `--shard` splits a project
// across CI runners by the durations in scripts/durations.json.
export default Vite.defineConfig({
  plugins: [
    stylex({
      devMode: "css-only",
      useCSSLayers: false,
      propertyValidationMode: "throw",
      unstable_moduleResolution: { type: "commonJS", rootDir: workspaceRoot },
    }),
  ],
  test: {
    retry: 0,
    sequence: { sequencer: Sequencer },
    projects: [
      {
        extends: true,
        test: {
          name: "pure",
          include: tests(".test.ts"),
          exclude: [...Vite.defaultExclude, ...integration, ...browser],
          maxWorkers: 2,
          testTimeout: 5000,
          hookTimeout: 10_000,
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: integration,
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        extends: true,
        test: {
          name: "browser",
          include: browser,
          globalSetup: ["apps/@mori-cli/tests/bundle.ts"],
          setupFiles: ["apps/@mori-cli/tests/pages.ts"],
          fileParallelism: false,
          testTimeout: 60_000,
          // A page draws, loads and scrolls while a test waits for it, which takes longer
          // than Vitest's second on a busy machine.
          expect: { poll: { timeout: 10_000 } },
          hookTimeout: 120_000,
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["apps/*/src/**/*.ts", "packages/*/src/**/*.ts"],
      reporter: ["text-summary", "html", "lcov", "json-summary"],
      reportOnFailure: true,
    },
  },
  fmt: {
    printWidth: 88,
    ignorePatterns: [
      "pixi.lock",
      "packages/*/examples/**",
      "packages/@mori-protocol/openapi.json",
    ],
  },
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: [
      ...cloudflare.ignorePatterns,
      "packages/*/examples/**",
      // An application of its own, which its test installs and checks outside the workspace.
      "scripts/fixtures/consumer/**",
    ],
    options: { typeAware: true, typeCheck: true },
    rules: {
      // Modules here are written to be read through a namespace, as Effect's are:
      // `Gateway.serve`, `Discovery.publish`, `NodeFs.readFile`.
      "import/no-namespace": "off",
    },
    overrides: [
      {
        // tla-ts checks every exported boolean function of a spec as an invariant, so
        // the target a `@leadsTo` tag names stays unexported, read only by tla-ts.
        files: ["**/specs/*.tla.ts"],
        rules: { "no-unused-vars": "off" },
      },
    ],
  },
});
