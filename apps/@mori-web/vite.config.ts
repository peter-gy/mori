import * as Vite from "vite-plus";

// `vp dev` proxies the API to a running `mori web`, which must list this origin
// with `--public-origin http://localhost:5173`.
export default Vite.defineConfig({
  server: {
    proxy: { "/api": { target: "http://127.0.0.1:2780", changeOrigin: true } },
  },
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
