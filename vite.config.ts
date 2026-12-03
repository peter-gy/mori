import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import * as Vite from "vite-plus";

const browser = ["apps/**/*.browser.test.ts", "apps/@mori-cli/tests/Browser.test.ts"];

export default Vite.defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: [
            "apps/**/*.test.ts",
            "packages/**/*.test.ts",
            "examples/**/*.test.ts",
            "scripts/**/*.test.ts",
          ],
          exclude: [...Vite.defaultExclude, ...browser],
        },
      },
      // Playwright drives Chromium against live hosts, so a test can lose a race with
      // a loaded runner. These tests get two retries and run without coverage.
      { extends: true, test: { name: "browser", include: browser, retry: 2 } },
    ],
    coverage: {
      provider: "v8",
      include: ["apps/*/src/**/*.ts", "packages/*/src/**/*.ts"],
      reporter: ["text-summary", "html", "lcov", "json-summary"],
      reportOnFailure: true,
    },
  },
  fmt: { printWidth: 88 },
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: cloudflare.ignorePatterns,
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
