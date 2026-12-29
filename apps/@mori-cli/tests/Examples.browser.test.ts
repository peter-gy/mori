/**
 * Every example notebook `mori demo` ships, run from the production web build: each
 * notebook on each host finishes with every cell current, and none fails but the cells
 * that show a failure by design, so the demo shows no other error to someone who opens
 * a notebook and chooses **Run document**. Every notebook then runs once more, and shows
 * the same again. The GitHub documents read GitHub's API from recorded responses, which
 * also count the requests a pass sends.
 */
import * as Child from "node:child_process";
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Session from "@mori/clients/Session";
import * as Relations from "@mori/protocol/Relations";
import * as Served from "@mori/core/testing/Served";
import * as GitHub from "@mori/hurl/testing/GitHub";
import { implementation as Mojo } from "@mori/mojo/host";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";

const root = Path.resolve(import.meta.dirname, "../../..");
const main = Path.join(root, "apps/@mori-cli/src/main.ts");
const checkout = process.env.MARIMO_CHECKOUT;
let demo: Child.ChildProcess | undefined;
let browser: Playwright.Browser;
let directory: string;
let launch: string;
let github: GitHub.Served;

/** The example files each host serves, by the host id in a notebook's address. */
const files = {
  sql: (name) => name.endsWith(".duckdb") || name.endsWith(".sqlite"),
  js: (name) => name.endsWith(".js"),
  cpp: (name) => name.endsWith(".cpp"),
  mojo: (name) => name.endsWith(".mojo"),
  lua: (name) => name.endsWith(".lua"),
  malloy: (name) => name.endsWith(".malloy") || name.endsWith(".malloynb"),
  python: (name) => name.endsWith(".py"),
  compose: (name) => name.endsWith(".mori"),
  hurl: (name) => name.endsWith(".hurl"),
  r: (name) => name.endsWith(".R"),
} satisfies Record<string, (name: string) => boolean>;

/** The cells each example shows failing on purpose, by the notebook's launcher name. */
const failing = {
  "failures.hurl": ["missing", "wrong", "timeout", "follow"],
} satisfies Record<string, ReadonlyArray<string>>;

/**
 * What differs from run to run by design, taken out before two runs are compared: how
 * long something took, when it happened, where it is in memory, and which execution it is.
 */
const passing: ReadonlyArray<readonly [RegExp, string]> = [
  [/ · [\d.,]+ m?s\b/g, ""],
  [/\b\d+(?:\.\d+)? ms\b/g, "0 ms"],
  [/\bexec-\w{16}\b/g, "exec"],
  [/\bat 0x[\da-f]+/g, "at 0x"],
  [/\bafter \d+ milliseconds\b/g, "after a while"],
  // How a request went, as the Hurl engine writes it into its output.
  [
    /(\\*"(?:started_at|expires_at|duration_ms|first_byte_ms)\\*":)(?:\\*"[^"\\]*\\*"|[\d.]+)/g,
    "$1",
  ],
  // The clock that the Julia set reads.
  [/"(?:began|took): [^"]*"/g, ""],
];

/** The GitHub requests one run of every example on a host sends. Each runs twice. */
const budget = new Map([
  ["hurl", 6],
  ["compose", 2],
]);

/** The last the demo logged. */
let logged = "";

beforeAll(async () => {
  if (!checkout) {
    return;
  }
  directory = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-examples-browser-"));
  github = await GitHub.serve();
  const web = inject("web");
  const child = Child.spawn(
    "bun",
    [
      main,
      "demo",
      "examples",
      "--port",
      "0",
      "--no-discovery",
      "--print-launch-link",
      "--web",
      web,
      "--marimo",
      checkout,
      "--variable",
      `github=${github.url}`,
    ],
    {
      cwd: directory,
      env: {
        ...process.env,
        XDG_STATE_HOME: directory,
        MARIMO_CHECKOUT: "",
        GITHUB_TOKEN: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  demo = child;
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
    logged = (logged + chunk).slice(-4000);
  });
  launch = await new Promise<string>((resolve, reject) => {
    const timer = setInterval(() => {
      const link = /web\s+(http:\/\/\S+#key=\S+)/.exec(output)?.[1];

      if (
        link !== undefined &&
        output.includes("Done running the documents that others link to.")
      ) {
        clearInterval(timer);
        resolve(link);
      }
    }, 100);
    child.once("exit", () => {
      clearInterval(timer);
      reject(new Error("mori demo exited before publishing its launch link"));
    });
  });
  browser = await Playwright.chromium.launch();
}, 300_000);

afterAll(async () => {
  await browser?.close();
  await github?.close();
  if (demo && demo.exitCode === null) {
    const exited = new Promise<void>((resolve) => {
      demo?.once("exit", () => resolve());
    });
    demo.kill("SIGTERM");
    await exited;
  }
  if (directory) {
    await Fs.rm(directory, { recursive: true, force: true });
  }
});

/** The example files under the demo's `examples` that `host` serves, by path. */
async function examples(host: string, matches: (name: string) => boolean) {
  const base = Path.join(directory, "examples", host);
  const entries = await Fs.readdir(base, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => entry.isFile() && matches(entry.name))
    .map((entry) => Path.relative(base, Path.join(entry.parentPath, entry.name)));
}

/** The launcher's notebook links on `host`, by their accessible name. */
async function notebooks(page: Playwright.Page, host: string) {
  await page.goto(launch);
  const links = page.locator(`a[href*="/h/${host}/n/"]`);
  await links.first().waitFor({ timeout: 30_000 });

  return links.evaluateAll((anchors) =>
    anchors.map((anchor) => ({
      href: anchor.getAttribute("href") ?? "",
      text: (anchor.textContent ?? "").replaceAll(/\s+/g, " ").trim(),
    })),
  );
}

/**
 * The cells of the open notebook that are not current, other than manual cells no run
 * has named and the cells that wait for one, with the text they show.
 */
const unsettled = (page: Playwright.Page) =>
  page.locator("article.nb-cell").evaluateAll((cells) =>
    cells.flatMap((cell) => {
      const status = cell.getAttribute("data-status");
      const text = (cell.textContent ?? "").replaceAll(/\s+/g, " ").slice(0, 300);

      // A manual cell, such as an HTTP POST, waits for someone to run it, and so do
      // the cells that read it.
      return status === "current" ||
        (status === "unexecuted" &&
          (cell.hasAttribute("data-manual") || cell.hasAttribute("data-waits")))
        ? []
        : [`${cell.getAttribute("data-cell")} ${status}: ${text}`];
    }),
  );

/**
 * Opens a notebook, runs it, answers any `input()` prompt, and answers the cells that
 * did not end current once nothing is left to run.
 *
 * The page replays the notebook's history before it knows what is stale, so the run
 * waits until the button is marked stale, or every cell is already current, before it
 * decides whether to click.
 */
async function run(page: Playwright.Page, href: string) {
  await page.goto(new URL(href, launch).toString());
  const button = page.getByRole("button", { name: /^Run (document|stale)/ });
  // A locator that waits for a missing button can consume the entire poll deadline.
  const stale = () =>
    button.evaluateAll((buttons) =>
      buttons.length === 1 ? buttons[0].hasAttribute("data-stale") : null,
    );
  try {
    await expect
      .poll(
        async () => {
          const pending = await stale();
          if (pending !== false) {
            return pending;
          }
          return page
            .locator("article.nb-cell")
            .evaluateAll(
              (cells) =>
                cells.length > 0 &&
                cells.every((cell) => cell.getAttribute("data-status") === "current"),
            );
        },
        { timeout: 30_000, message: `${href} shows what to run` },
      )
      .toBe(true);
  } catch (error) {
    const state = await page.evaluate(() => ({
      gate: Boolean(document.querySelector(".gate")),
      failed: Boolean(document.querySelector(".page-failure")),
      status: document.querySelector(".ws-status-text")?.textContent,
      buttons: document.querySelectorAll("button.run-stale").length,
      cells: Array.from(document.querySelectorAll("article.nb-cell"), (cell) =>
        cell.getAttribute("data-status"),
      ),
    }));
    const streams = (await page.requests()).flatMap((request) => {
      const path = new URL(request.url()).pathname;
      const status =
        request.existingResponse()?.status() ??
        (request.failure() ? "failed" : "pending");
      return path.endsWith("/events") ? [`${path} ${status}`] : [];
    });
    const errors = (await page.pageErrors()).map((failure) => failure.name);
    throw new Error(
      `${href} did not become ready: ${JSON.stringify({ state, streams, errors })}`,
      { cause: error },
    );
  }
  if (await stale()) {
    await button.click();
  }
  await finished(page, href);

  return unsettled(page);
}

/** Answers any `input()` prompt until nothing of the notebook is left to run. */
async function finished(page: Playwright.Page, href: string) {
  const prompt = page.locator("article.nb-cell input[name=answer]");
  const settled = async () => {
    if (await prompt.count()) {
      await prompt.first().fill("28");
      await prompt.first().press("Enter");
    }
    const fresh = await page.getByRole("button", { name: "Run stale 0" }).count();
    const busy = await page
      .locator(
        'article.nb-cell:is([data-status="queued"], [data-status="running"], [data-status="unexecuted"]:not([data-manual], [data-waits]))',
      )
      .count();

    return fresh === 1 && busy === 0;
  };
  try {
    await expect.poll(settled, { timeout: 120_000, interval: 500 }).toBe(true);
  } catch (error) {
    const sent = (await page.requests()).flatMap((request) =>
      request.method() === "POST"
        ? [
            `${new URL(request.url()).pathname} ${request.existingResponse()?.status() ?? request.failure()?.errorText ?? "pending"}`,
          ]
        : [],
    );
    const status = await page.locator(".ws-status-text").allTextContents();
    throw new Error(
      `${href} did not finish its run: ${JSON.stringify({ status, sent, logged })} Its unsettled cells: ${JSON.stringify(await unsettled(page))}`,
      { cause: error },
    );
  }
}

/** Whether a cell is a query, on a host of queries or in a composite notebook. */
const queries = (state: Session.NotebookState, cell: string) =>
  /^%%(?:sql|malloy)\b/.test(state.cells.get(cell)?.code ?? "") ||
  ["sql", "malloy"].includes(state.syntax?.language ?? "");

/** What a cell showed last: how it ended, its output, its text, and its variables. */
const shown = (state: Session.NotebookState, cell: string) => {
  const execution = [...state.executions.values()].findLast(
    (item) => item.cell_id === cell,
  );
  const of = <A extends { readonly execution_id: string | null }>(
    items: ReadonlyMap<string, A>,
  ) => [...items.values()].filter((item) => item.execution_id === execution?.id);
  const text = JSON.stringify({
    outcome: execution?.state.status === "completed" && execution.state.outcome,
    outputs: of(state.outputs).map(({ media }) => {
      const table = Relations.detach(media);

      // SQL gives rows in any order when a query asks for none, and a table shows some.
      return table.descriptor !== undefined && queries(state, cell)
        ? [table.descriptor.columns, table.descriptor.rows]
        : media;
    }),
    console: of(state.consoles).map(({ content }) => content),
    variables: of(state.variables)
      .map(({ name, type, preview }) => `${name}: ${type} = ${preview}`)
      .toSorted(),
  });

  return passing.reduce((kept, [pattern, by]) => kept.replaceAll(pattern, by), text);
};

/**
 * Runs every cell of the open notebook again, other than manual ones and what reads them,
 * and answers the cells that show something else than they did.
 */
async function again(page: Playwright.Page, host: string) {
  const token = await page.evaluate(() => sessionStorage.getItem("mori-web-session"));
  const id = (await page.requests())
    .map((request) => /\/notebooks\/([^/]+)\/events/.exec(request.url())?.[1])
    .findLast((found) => found !== undefined);
  const session = new Session.NotebookSession(
    Session.connect({
      url: new URL(`/api/hosts/${host}/marimo`, launch).toString(),
      token: token ?? "",
      // The gateway takes a change only from its own page.
      fetch: (input, init) => {
        const request = new Request(input, init);

        request.headers.set("origin", new URL(launch).origin);

        return fetch(request);
      },
    }).notebook(decodeURIComponent(id ?? "")),
  );

  try {
    const { cells: known } = await session.ready;
    const waiting = await page
      .locator("article.nb-cell[data-manual]")
      .evaluateAll((cells) =>
        cells.map((cell) => cell.getAttribute("data-cell") ?? ""),
      );
    // What a manual cell did, such as deleting a notebook, counts for its readers too.
    const manual = new Set(waiting);

    for (const cell of manual) {
      for (const [reader, { refs }] of Object.entries(
        session.state.analysis?.cells ?? {},
      )) {
        if (
          refs.some((name) => session.state.analysis?.cells[cell]?.defs.includes(name))
        ) {
          manual.add(reader);
        }
      }
    }
    const cells = [...known.keys()].filter((cell) => !manual.has(cell));
    const before = new Map(cells.map((cell) => [cell, shown(session.state, cell)]));
    const run = await session.client.run({
      cells: cells.map((cell) => ({ id: cell })),
    });

    if (!run.ok) {
      throw new Error(run.problem.title);
    }
    const prompt = page.locator("article.nb-cell input[name=answer]");

    await expect
      .poll(
        async () => {
          if (await prompt.count()) {
            await prompt.first().fill("28");
            await prompt.first().press("Enter");
          }

          return session.state.runs.get(run.data.id)?.state.status;
        },
        { timeout: 120_000, interval: 250 },
      )
      .toBe("completed");

    return cells.flatMap((cell) => {
      const [was, is] = [before.get(cell) ?? "", shown(session.state, cell)];
      let at = 0;

      while (at < is.length && is[at] === was[at]) {
        at += 1;
      }

      return was === is
        ? []
        : [
            `${known.get(cell)?.name} (${cell}) showed ${was.slice(Math.max(0, at - 40), at + 120)}, then ${is.slice(Math.max(0, at - 40), at + 400)}`,
          ];
    });
  } finally {
    session.close();
  }
}

for (const [host, matches] of Object.entries(files)) {
  it.skipIf(!checkout || (host === "mojo" && !Served.installed(Mojo)))(
    `runs every ${host} example twice without a failing cell`,
    async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const crashes: Array<string> = [];
      page.on("pageerror", (error) => crashes.push(error.message));

      try {
        const links = await notebooks(page, host);
        const shipped = await examples(host, matches);
        expect(shipped.length).toBeGreaterThan(0);
        for (const path of shipped) {
          const name = Path.basename(path).replace(/\.py$/, "");
          expect(
            links.some((link) => link.text.startsWith(name)),
            `${path} is in the launcher`,
          ).toBe(true);
        }

        const report: Record<string, ReadonlyArray<string>> = {};
        const sent = github.requests.length;
        for (const link of links) {
          const expected: ReadonlyArray<string> =
            Object.entries(failing).find(([name]) => link.text.startsWith(name))?.[1] ??
            [];
          const left = (await run(page, link.href)).filter(
            (line) => !expected.some((id) => line.startsWith(`${id} failed:`)),
          );
          const changed = await again(page, host);

          if (left.length > 0 || changed.length > 0) {
            report[link.text] = [...left, ...changed];
          }
        }
        expect(report).toEqual({});
        expect(crashes).toEqual([]);
        expect(github.requests.length - sent).toBe(2 * (budget.get(host) ?? 0));
      } finally {
        await page.close();
      }
    },
    600_000,
  );
}
