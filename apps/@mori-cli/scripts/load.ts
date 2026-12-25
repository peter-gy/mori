/**
 * Measures how a running `mori web` or `mori demo` loads on a slow phone.
 *
 * ```sh
 * bun run --cwd apps/@mori-cli load '<launch link>' coffee.mori city_bikes.duckdb
 * ```
 *
 * It opens the launcher and each named document with an empty cache in a phone-sized
 * page, whose processor runs at a quarter of its speed on a connection of 9 Mbit/s with
 * 85 ms of delay, and prints the median of three visits:
 *
 * - `drawn`: until the page shows its documents or its first cell,
 * - `lcp`: until its largest text or picture showed,
 * - `blocked`: how long tasks kept the page from answering, past 50 ms each,
 * - `shift`: how far its content moved while it loaded, as Chromium scores it,
 * - `js` and `all`: kilobytes on the wire, those of open event streams included.
 *
 * `--fast` measures without the slowdown.
 *
 * @module
 */
import * as NodeUtil from "node:util";
import * as Playwright from "playwright";

const visits = 3;
const row = 'a[href*="/n/"]';

const { positionals, values } = NodeUtil.parseArgs({
  allowPositionals: true,
  options: { fast: { type: "boolean", default: false } },
});
const [link, ...documents] = positionals;

if (link === undefined || !URL.canParse(link)) {
  process.stderr.write(
    "Pass the launch link that mori web --print-launch-link or mori demo --print-launch-link prints.\n",
  );
  process.exit(1);
}

/** What the page's observers add up. */
declare global {
  interface Window {
    moriLoad: { blocked: number; lcp: number; shift: number };
  }
}

const observe = () => {
  const load = { blocked: 0, lcp: 0, shift: 0 };
  window.moriLoad = load;
  const add = {
    longtask: (entry: PerformanceEntry) => {
      load.blocked += Math.max(0, entry.duration - 50);
    },
    "largest-contentful-paint": (entry: PerformanceEntry) => {
      load.lcp = entry.startTime;
    },
    "layout-shift": (entry: PerformanceEntry) => {
      if ("value" in entry && typeof entry.value === "number") {
        load.shift += entry.value;
      }
    },
  };
  for (const [type, count] of Object.entries(add)) {
    new PerformanceObserver((list) => {
      list.getEntries().forEach((entry) => count(entry));
    }).observe({ type, buffered: true });
  }
};

const browser = await Playwright.chromium.launch();
const newContext = () =>
  browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

/** Opens the launch link once, for the session a tab keeps and the documents' addresses. */
const enter = async () => {
  const context = await newContext();
  try {
    const page = await context.newPage();
    await page.goto(link);
    await page.waitForSelector(row);
    const session = await page.evaluate(() => Object.entries(sessionStorage));
    const addresses = new Map<string, string>();
    for (const name of documents) {
      const found = page.locator(row).filter({ hasText: name }).first();
      const address = await found.getAttribute("href", { timeout: 5000 });
      if (address !== null) {
        addresses.set(name, address);
      }
    }
    return { session, addresses };
  } finally {
    await context.close();
  }
};

const { session, addresses } = await enter();

const visit = async (path: string, drawn: string) => {
  const context = await newContext();
  try {
    await context.addInitScript((entries) => {
      for (const [key, value] of entries) {
        sessionStorage.setItem(key, String(value));
      }
    }, session);
    await context.addInitScript(observe);
    const page = await context.newPage();
    const devtools = await context.newCDPSession(page);
    const wire = { js: 0, all: 0, requests: 0 };
    const scripts = new Set<string>();
    devtools.on("Network.responseReceived", ({ requestId, type }) => {
      wire.requests += 1;
      if (type === "Script") {
        scripts.add(requestId);
      }
    });
    // An event stream never finishes, so its bytes count as they arrive.
    devtools.on("Network.dataReceived", ({ requestId, encodedDataLength }) => {
      wire.all += encodedDataLength;
      wire.js += scripts.has(requestId) ? encodedDataLength : 0;
    });
    await devtools.send("Network.enable");
    await devtools.send("Network.setCacheDisabled", { cacheDisabled: true });
    if (!values.fast) {
      await devtools.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      await devtools.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 85,
        downloadThroughput: 9e6 / 8,
        uploadThroughput: 1.5e6 / 8,
      });
    }
    const start = performance.now();
    await page.goto(new URL(path, link).origin + path);
    await page.waitForSelector(drawn, { timeout: 60_000 });
    const ready = performance.now() - start;
    await page.waitForTimeout(values.fast ? 1500 : 4000);
    const load = await page.evaluate(() => window.moriLoad);

    return {
      drawn: ready,
      lcp: load.lcp,
      blocked: load.blocked,
      shift: load.shift,
      js: wire.js / 1000,
      all: wire.all / 1000,
      requests: wire.requests,
    };
  } finally {
    await context.close();
  }
};

type Load = Awaited<ReturnType<typeof visit>>;

const median = (loads: ReadonlyArray<Load>, name: keyof Load) =>
  loads.map((load) => load[name]).toSorted((a, b) => a - b)[Math.floor(visits / 2)] ??
  0;

const rows = [
  ["page", "drawn ms", "lcp ms", "blocked ms", "shift", "js kB", "all kB", "requests"],
];
for (const [name, path, drawn] of [
  ["launcher", "/", row],
  ...[...addresses].map(([name, path]) => [name, path, "article"] as const),
] as const) {
  const loads: Array<Load> = [];
  for (let count = 0; count < visits; count += 1) {
    loads.push(await visit(path, drawn));
  }
  rows.push([
    name,
    ...(["drawn", "lcp", "blocked"] as const).map((key) =>
      median(loads, key).toFixed(0),
    ),
    median(loads, "shift").toFixed(3),
    ...(["js", "all", "requests"] as const).map((key) => median(loads, key).toFixed(0)),
  ]);
}
const widths = rows[0]?.map((_, column) =>
  Math.max(...rows.map((cells) => cells[column]?.length ?? 0)),
);
for (const cells of rows) {
  process.stdout.write(
    `${cells.map((cell, column) => cell.padEnd(widths?.[column] ?? 0)).join("  ")}\n`,
  );
}
await browser.close();
