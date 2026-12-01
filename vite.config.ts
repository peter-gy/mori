import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import * as Vite from "vite-plus";

export default Vite.defineConfig({
  test: {
    include: ["apps/**/*.test.ts", "packages/**/*.test.ts", "examples/**/*.test.ts"],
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
  },
});
