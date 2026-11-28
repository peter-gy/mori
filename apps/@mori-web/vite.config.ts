import * as Vite from "vite-plus";

function gatewayProxy() {
  const url = URL.parse(process.env.MORI_GATEWAY_URL ?? "");

  if (
    url === null ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username !== "" ||
    url.password !== "" ||
    url.href !== url.origin + "/"
  ) {
    throw new Error(
      "Set MORI_GATEWAY_URL to the origin of a running mori web gateway.",
    );
  }

  process.stdout.write(`mori dev proxies /api to ${url.origin}\n`);

  return { "/api": { target: url.origin, changeOrigin: true } };
}

export default Vite.defineConfig({
  plugins: [
    {
      name: "mori-gateway",
      config(_config, { command, isPreview }) {
        if (command === "serve" && isPreview !== true) {
          return { server: { proxy: gatewayProxy() } };
        }

        return undefined;
      },
    },
  ],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "marimo-client",
              test: /node_modules\/(?:zod|@marimo-team\/client)\//,
            },
          ],
        },
      },
    },
  },
});
