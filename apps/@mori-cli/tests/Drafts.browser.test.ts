/**
 * Typed code in the production web build, in Chromium, against a JavaScript host: it
 * stays under the caret while a stream reset brings a fresh snapshot, and survives
 * another client deleting its cell and a restart of the host's process.
 */
import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Edit from "@mori/clients/Edit";
import * as Session from "@mori/clients/Session";
import { implementation as Js } from "@mori/js/host";
import { Effect, Exit, Result, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const scope = Scope.makeUnsafe();
const source = ["alpha", "beta", "gamma"]
  .map((name, index) => `// @cell ${name}\nconst ${name} = ${index + 1};\n`)
  .join("\n");
/** Reloads that end a request of a run: before it gets to the host, or before its answer. */
const cuts = [
  { name: "cut-edit", path: /\/edits$/, taken: false },
  { name: "cut-edit-answer", path: /\/edits$/, taken: true },
  { name: "cut-run", path: /\/runtime\/runs$/, taken: false },
  { name: "cut-run-answer", path: /\/runtime\/runs$/, taken: true },
  { name: "cut-save", path: /\/save$/, taken: false },
];
let browser: Playwright.Browser;
let directory: string;
let launch: string;
let connection: Session.Connection;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-drafts-"));
  const web = inject("web");
  await Promise.all(
    [
      "reset",
      "deleted",
      "unanswered",
      "reloaded",
      "crashed",
      "closed",
      "refused",
      "resumed",
      "overtaken",
      "behind",
      "typing",
      "returned",
      "left",
      ...cuts.map(({ name }) => name),
    ].map((name) => NodeFs.writeFile(NodePath.join(directory, `${name}.js`), source)),
  );
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const js = yield* serveHost({
        host: Js.host({ root: directory }),
        port: 0,
        discovery: false,
        name: "mori-js",
      });
      connection = { url: js.api, token: js.token } satisfies Session.Connection;
      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "drafts-test",
        discover: false,
        hosts: [{ id: "js", name: "Drafts", url: js.api, token: js.token }],
      });
    }).pipe(Scope.provide(scope)),
  );
  launch = served.open;
  browser = await Playwright.chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  if (directory) {
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
});

const open = async (page: Playwright.Page, notebook: string) => {
  await page.goto(launch);
  await page.getByRole("link", { name: new RegExp(`^${notebook}\\.js`) }).click();
  await page.getByRole("article", { name: "Cell 3: gamma" }).waitFor();
  return page.getByRole("region", { name: "Notebook view" });
};

/**
 * Lets the test cut the page's notebook stream and answer the reconnect with a `reset`
 * whose snapshot does not come until the test ends that answer too.
 */
const controlStreams = (page: Playwright.Page) =>
  page.addInitScript(`(() => {
    const fetch = window.fetch;
    let cut = () => {};
    let resetting = false;
    window.cutWithReset = () => { resetting = true; cut(); };
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/\\/notebooks\\/[^/]+\\/events/.test(url)) return fetch(input, init);
      if (resetting) {
        resetting = false;
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("event: reset\\ndata: {}\\n\\n"));
            window.sendSnapshot = () => controller.close();
          },
        }), { headers: { "content-type": "text/event-stream" } });
      }
      const response = await fetch(input, init);
      const reader = response.body.getReader();
      let open = true;
      return new Response(new ReadableStream({
        start(controller) {
          cut = () => { open = false; controller.close(); void reader.cancel(); };
        },
        async pull(controller) {
          const { done, value } = await reader.read();
          if (!open) return;
          if (done) controller.close(); else controller.enqueue(value);
        },
        cancel: (reason) => reader.cancel(reason),
      }), response);
    };
  })()`);

/** Lets the test hold back what the notebook's stream shows, from `hold` until `flow`. */
const damStream = (page: Playwright.Page) =>
  page.addInitScript(`(() => {
      const fetch = window.fetch;
      let held = false;
      const wake = [];
      window.hold = () => { held = true; };
      window.flow = () => { held = false; wake.splice(0).forEach((go) => go()); };
      window.fetch = async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        const response = await fetch(input, init);
        if (!/\\/notebooks\\/[^/]+\\/events/.test(url)) return response;
        const reader = response.body.getReader();
        return new Response(new ReadableStream({
          async pull(controller) {
            const { done, value } = await reader.read();
            if (held) await new Promise((go) => wake.push(go));
            if (done) controller.close(); else controller.enqueue(value);
          },
          cancel: (reason) => reader.cancel(reason),
        }), response);
      };
    })()`);

it("keeps typed code, focus, caret and undo through a stream reset", async () => {
  const page = await browser.newPage();
  try {
    await controlStreams(page);
    const pane = await open(page, "reset");
    const editor = pane.getByRole("textbox", { name: "Code of beta" });
    const status = page.locator(".ws-status-text");
    await editor.click();
    await editor.press("End");
    await editor.pressSequentially(" // mine");
    await editor.press("ArrowLeft");
    const element = await editor.elementHandle();
    const state = () =>
      editor.evaluate(
        (node: HTMLTextAreaElement, before) => ({
          same: node === before,
          focused: document.activeElement === node,
          caret: node.selectionStart,
          value: node.value,
        }),
        element,
      );
    const typed = await state();
    expect(typed).toMatchObject({ same: true, focused: true });
    expect(typed.value).toContain(" // mine");

    await page.evaluate("window.cutWithReset()");
    await expect.poll(() => status.textContent()).toBe("Catching up…");
    await page.waitForFunction("window.sendSnapshot !== undefined");
    expect(await pane.getByRole("article").count()).toBe(3);
    expect(await state()).toEqual(typed);
    const run = pane
      .getByRole("article", { name: "Cell 2: beta" })
      .getByRole("button", { name: "Save and run" });
    expect(await run.isDisabled()).toBe(true);
    await editor.pressSequentially("!");

    await page.evaluate("window.sendSnapshot()");
    await expect.poll(() => status.textContent()).toBe("Live · 3 cells");
    expect(await state()).toMatchObject({ same: true, focused: true });
    expect(await editor.inputValue()).toContain(" // min!e");
    await editor.press("ControlOrMeta+z");
    expect(await editor.inputValue()).not.toContain("!");
    expect(await run.isEnabled()).toBe(true);
  } finally {
    await page.close();
  }
});

it("offers code typed into a cell that another client deleted", async () => {
  const page = await browser.newPage();
  const client = Session.connect(connection);
  const catalog = new Session.HostSession(client);
  let peer: Session.NotebookSession | undefined;
  try {
    const pane = await open(page, "deleted");
    await pane.getByRole("textbox", { name: "Code of beta" }).fill("const beta = 20;");

    const { notebooks } = await catalog.waitFor((state) =>
      [...state.notebooks.values()].some(({ name }) => name.startsWith("deleted")),
    );
    const id = [...notebooks.values()].find(({ name }) =>
      name.startsWith("deleted"),
    )?.id;
    peer = catalog.notebook(id ?? "");
    const state = await peer.ready;
    const cell = Session.named(state, "beta")[0] ?? "";
    const planned = Edit.plan(state, Edit.read(state), [
      { kind: "delete_cell", id: cell },
    ]);
    const deleted = await peer.client.edit(Result.getOrThrow(planned).changes);
    expect(deleted.ok).toBe(true);

    const notice = pane.getByRole("note");
    await expect
      .poll(() => notice.textContent())
      .toContain("beta was deleted elsewhere. The code you typed is kept.");
    expect(await pane.getByRole("article").count()).toBe(2);
    await notice.getByRole("button", { name: "Add it back" }).click();

    await expect.poll(() => pane.getByRole("article").count()).toBe(3);
    await notice.waitFor({ state: "detached" });
    const restored = await peer.waitFor((current) =>
      Session.cells(current).some(({ code }) => code === "const beta = 20;"),
    );
    expect(restored.document?.order[1]).toBe(cell);
  } finally {
    peer?.close();
    catalog.close();
    await page.close();
  }
}, 60_000);

it("settles a draft the host took when the answer to its edit is lost", async () => {
  const page = await browser.newPage();
  try {
    const pane = await open(page, "unanswered");
    const cell = pane.getByRole("article", { name: "Cell 2: beta" });
    const editor = pane.getByRole("textbox", { name: "Code of beta" });
    const toasts = page.locator(".md-toast");
    let sent = 0;
    // The host does the work, and the gateway loses its answer.
    await page.route(/\/edits$/, async (route) => {
      sent += 1;
      await route.fetch();
      await route.fulfill({ status: 502, contentType: "application/json", body: "{}" });
    });
    await editor.fill("const beta = 20;");
    expect(await cell.getByText("edited here").count()).toBe(1);
    await editor.press("Shift+Enter");

    await expect
      .poll(() => toasts.allTextContents(), { timeout: 15_000 })
      .toEqual([expect.stringContaining("The host did not confirm this")]);
    expect(sent).toBe(4);
    expect(await editor.inputValue()).toBe("const beta = 20;");
    expect(await cell.getByText("edited here").count()).toBe(0);
    expect(await cell.getByText("changed elsewhere").count()).toBe(0);
    await expect.poll(() => toasts.count(), { timeout: 15_000 }).toBe(0);

    // Changing the cell back and making the change again reaches the host both times.
    await page.unroute(/\/edits$/);
    const file = () =>
      NodeFs.readFile(NodePath.join(directory, "unanswered.js"), "utf8");
    for (const code of ["const beta = 2;", "const beta = 20;"]) {
      await editor.fill(code);
      await editor.press("Shift+Enter");
      await expect
        .poll(
          async () => ({
            page: await page.locator(".save-state").textContent(),
            saved: (await file()).includes(code),
          }),
          { timeout: 15_000 },
        )
        .toEqual({ page: "Saved", saved: true });
      expect(await editor.inputValue()).toBe(code);
    }
    expect(await toasts.count()).toBe(0);
  } finally {
    await page.close();
  }
}, 90_000);

it("brings typed code back after a reload, in its own tab only", async () => {
  const page = await browser.newPage();
  try {
    const pane = await open(page, "reloaded");
    const beta = pane.getByRole("textbox", { name: "Code of beta" });
    await beta.fill("const beta = 20;");

    await page.reload();
    await expect.poll(() => beta.inputValue()).toBe("const beta = 20;");

    // Another tab on the document has none of this one's code.
    const other = await browser.newPage();
    const theirs = (await open(other, "reloaded")).getByRole("textbox", {
      name: "Code of beta",
    });
    expect(await theirs.inputValue()).toBe("const beta = 2;");
    await other.close();

    await beta.press("Shift+Enter");
    await expect
      .poll(() => NodeFs.readFile(NodePath.join(directory, "reloaded.js"), "utf8"), {
        timeout: 10_000,
      })
      .toContain("const beta = 20;");
    await page.reload();
    await expect.poll(() => beta.inputValue()).toBe("const beta = 20;");
    await expect.poll(() => pane.getByText("edited here").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

it("brings typed code back after the tab crashed", async () => {
  const page = await browser.newPage();
  try {
    const pane = await open(page, "crashed");
    await pane.getByRole("textbox", { name: "Code of beta" }).fill("const beta = 21;");

    const devtools = await page.context().newCDPSession(page);
    const crashed = page.waitForEvent("crash");
    devtools.send("Page.crash").catch(() => {});
    await crashed;
    // Playwright gives a crashed page up, so its session reloads and reads the tab.
    await devtools.send("Page.reload");
    await expect
      .poll(
        async () => {
          const { result } = await devtools.send("Runtime.evaluate", {
            expression: `document.querySelector('[aria-label="Code of beta"]')?.value`,
          });
          return result.value as unknown;
        },
        { timeout: 15_000 },
      )
      .toBe("const beta = 21;");
  } finally {
    await page.close();
  }
}, 60_000);

/** The notice that offers code from tabs that closed. */
const offered = (page: Playwright.Page) =>
  page.getByRole("region", { name: "Code you have not sent" });

it("offers the code of a closed tab in one other tab, and puts it back", async () => {
  const context = await browser.newContext();
  try {
    const first = await context.newPage();
    const dialogs: Array<string> = [];
    first.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      void dialog.accept();
    });
    const typed = (await open(first, "closed")).getByRole("textbox", {
      name: "Code of beta",
    });
    await typed.click();
    await typed.fill("const beta = 20;");
    // An open tab keeps its code to itself.
    const second = await context.newPage();
    await open(second, "closed");
    await second.waitForTimeout(300);
    expect(await offered(second).count()).toBe(0);
    await first.goto("about:blank");
    await first.close();
    expect(dialogs).toEqual([]);

    await second.reload();
    const draft = offered(second).getByRole("article", { name: "beta" });
    await expect
      .poll(() => draft.textContent(), { timeout: 10_000 })
      .toContain("const beta = 20;");
    const third = await context.newPage();
    await open(third, "closed");
    await third.waitForTimeout(300);
    expect(await offered(third).count()).toBe(0);

    // The offer outlives a reload until someone deals with it.
    await second.reload();
    await draft.getByRole("button", { name: "Put the code of beta back" }).click();
    await offered(second).waitFor({ state: "detached" });
    const beta = second.getByRole("textbox", { name: "Code of beta" });
    expect(await beta.inputValue()).toBe("const beta = 20;");
    await beta.press("Shift+Enter");
    await expect
      .poll(() => NodeFs.readFile(NodePath.join(directory, "closed.js"), "utf8"), {
        timeout: 10_000,
      })
      .toContain("const beta = 20;");
  } finally {
    await context.close();
  }
}, 60_000);

it("offers the code of a tab that crashed and never came back once", async () => {
  const context = await browser.newContext();
  try {
    const first = await context.newPage();
    await (
      await open(first, "crashed")
    )
      .getByRole("textbox", { name: "Code of gamma" })
      .fill("const gamma = 30;");
    const devtools = await context.newCDPSession(first);
    const crashed = first.waitForEvent("crash");
    devtools.send("Page.crash").catch(() => {});
    await crashed;

    const second = await context.newPage();
    await open(second, "crashed");
    const draft = offered(second).getByRole("article", { name: "gamma" });
    await expect
      .poll(() => draft.textContent(), { timeout: 10_000 })
      .toContain("const gamma = 30;");
    await draft.getByRole("button", { name: "Discard the code of gamma" }).click();
    await offered(second).waitFor({ state: "detached" });
    await second.close();

    const third = await context.newPage();
    await open(third, "crashed");
    await third.waitForTimeout(300);
    expect(await offered(third).count()).toBe(0);
  } finally {
    await context.close();
  }
}, 60_000);

it("asks before the page goes with code the browser refused to store", async () => {
  const page = await browser.newPage();
  try {
    const beta = (await open(page, "refused")).getByRole("textbox", {
      name: "Code of beta",
    });
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("Full", "QuotaExceededError");
      };
    });
    // Browsers ask only after someone used the page.
    await beta.click();
    await beta.fill("const beta = 20;");
    // The page starts to ask a frame after the browser refused.
    await page.waitForTimeout(300);
    const asked = page.waitForEvent("dialog");
    const leaving = page.reload({ timeout: 1000 }).catch(() => null);
    const dialog = await asked;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    expect(await leaving).toBeNull();
    expect(await beta.inputValue()).toBe("const beta = 20;");

    // Without code to lose the page goes at once.
    await beta.press("Escape");
    await expect.poll(() => beta.inputValue()).toBe("const beta = 2;");
    await page.waitForTimeout(300);
    const dialogs: Array<string> = [];
    page.on("dialog", (late) => {
      dialogs.push(late.type());
      void late.accept();
    });
    await page.reload();
    expect(dialogs).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

it.each(cuts)(
  "runs and saves once when a reload cuts a request off: $name",
  async ({ name, path, taken }) => {
    const page = await browser.newPage();
    const catalog = new Session.HostSession(Session.connect(connection));
    let peer: Session.NotebookSession | undefined;
    try {
      const pane = await open(page, name);
      const { notebooks } = await catalog.waitFor((state) =>
        [...state.notebooks.values()].some((entry) =>
          entry.name.startsWith(`${name}.`),
        ),
      );
      const id = [...notebooks.values()].find((entry) =>
        entry.name.startsWith(`${name}.`),
      )?.id;
      peer = catalog.notebook(id ?? "");
      await peer.ready;
      const beta = pane.getByRole("textbox", { name: "Code of beta" });
      const reached = Promise.withResolvers<void>();
      await page.route(
        path,
        async (route) => {
          if (taken) {
            await route.fetch();
          }
          // The request stays without an answer until the reload ends it.
          reached.resolve();
        },
        { times: 1 },
      );
      await beta.fill("const beta = 20;");
      await beta.press("Shift+Enter");
      await reached.promise;
      await page.reload();

      await expect
        .poll(() => NodeFs.readFile(NodePath.join(directory, `${name}.js`), "utf8"), {
          timeout: 10_000,
        })
        .toContain("const beta = 20;");
      await expect
        .poll(() =>
          pane
            .getByRole("article", { name: "Cell 2: beta" })
            .getAttribute("data-status"),
        )
        .toBe("current");
      expect(await beta.inputValue()).toBe("const beta = 20;");
      await expect.poll(() => pane.getByText("edited here").count()).toBe(0);
      const { runs } = await peer.waitFor((state) => state.runs.size > 0);
      expect(runs.size).toBe(1);
    } finally {
      peer?.close();
      catalog.close();
      await page.close();
    }
  },
  60_000,
);

it("locks code that goes out again after a reload, so nobody discards what lands", async () => {
  const page = await browser.newPage();
  try {
    const pane = await open(page, "resumed");
    const cell = pane.getByRole("article", { name: "Cell 2: beta" });
    const beta = pane.getByRole("textbox", { name: "Code of beta" });
    // The first page's edit never leaves, and the second page's takes its time.
    const go = Promise.withResolvers<void>();
    await page.route(/\/edits$/, () => {}, { times: 1 });
    const pressed = page.waitForRequest(/\/edits$/);
    await beta.fill("const beta = 20;");
    await beta.press("Shift+Enter");
    await pressed;
    await page.route(/\/edits$/, async (route) => {
      await go.promise;
      await route.continue();
    });
    await page.reload();

    await cell.getByText("sending…").waitFor();
    expect(await cell.getByText("edited here").count()).toBe(0);
    await beta.press("Escape");
    await beta.press("End");
    await beta.pressSequentially(" // later");
    expect(await beta.inputValue()).toBe("const beta = 20;");
    go.resolve();
    await expect.poll(() => cell.getAttribute("data-status")).toBe("current");
    await expect.poll(() => cell.getByText("sending…").count()).toBe(0);
    expect(await cell.getByText("edited here").count()).toBe(0);

    // What is typed now starts from the page's own edit, and meets no conflict.
    await beta.press("End");
    await beta.pressSequentially(" // later");
    await beta.press("Shift+Enter");
    await expect
      .poll(() => NodeFs.readFile(NodePath.join(directory, "resumed.js"), "utf8"), {
        timeout: 10_000,
      })
      .toContain("const beta = 20; // later");
    expect(await page.locator(".md-toast").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

it("says that code sent again after a reload met someone else's", async () => {
  const page = await browser.newPage();
  const peer = await browser.newPage();
  try {
    const pane = await open(page, "overtaken");
    const beta = pane.getByRole("textbox", { name: "Code of beta" });
    await page.route(/\/edits$/, () => {}, { times: 1 });
    const pressed = page.waitForRequest(/\/edits$/);
    await beta.fill("const beta = 20;");
    await beta.press("Shift+Enter");
    await pressed;
    const theirs = (await open(peer, "overtaken")).getByRole("textbox", {
      name: "Code of beta",
    });
    await theirs.fill("const beta = 99;");
    await theirs.press("Shift+Enter");
    const file = () =>
      NodeFs.readFile(NodePath.join(directory, "overtaken.js"), "utf8");
    await expect.poll(file, { timeout: 10_000 }).toContain("const beta = 99;");

    await page.reload();
    await expect
      .poll(() => page.locator(".md-toast").allTextContents())
      .toEqual([expect.stringContaining("Another client edited this cell first")]);
    await pane.getByText("changed elsewhere").waitFor();
    expect(await beta.inputValue()).toBe("const beta = 20;");
    expect(await file()).toContain("const beta = 99;");
  } finally {
    await page.close();
    await peer.close();
  }
}, 60_000);

it("writes one cell after another while the stream is behind", async () => {
  const page = await browser.newPage();
  try {
    await damStream(page);
    const pane = await open(page, "behind");
    const file = () => NodeFs.readFile(NodePath.join(directory, "behind.js"), "utf8");
    // Starting a runtime waits for the stream, so it runs before that falls behind.
    await page.getByRole("button", { name: /^Run (document|stale)/ }).click();
    await expect
      .poll(() =>
        pane
          .getByRole("article", { name: "Cell 3: gamma" })
          .getAttribute("data-status"),
      )
      .toBe("current");
    await page.evaluate("window.hold()");
    const increase = pane.getByRole("button", { name: "Increase alpha" });
    for (let press = 0; press < 4; press++) {
      await increase.click();
      await page.waitForTimeout(100);
    }
    await expect.poll(file, { timeout: 10_000 }).toContain("const alpha = 5;");
    expect(await pane.getByRole("spinbutton", { name: "alpha" }).inputValue()).toBe(
      "5",
    );
    const beta = pane.getByRole("textbox", { name: "Code of beta" });
    await beta.fill("const beta = 20;");
    await beta.press("Shift+Enter");
    await expect.poll(file, { timeout: 10_000 }).toContain("const beta = 20;");
    // Changes on top of the page's own code need nothing from the stream either.
    await beta.fill("const beta = 21;");
    await beta.press("Shift+Enter");
    await expect.poll(file, { timeout: 10_000 }).toContain("const beta = 21;");

    await page.evaluate("window.flow()");
    await expect
      .poll(() =>
        pane.getByRole("article", { name: "Cell 2: beta" }).getAttribute("data-status"),
      )
      .toBe("current");
    expect(await beta.inputValue()).toBe("const beta = 21;");
    expect(await page.locator(".md-toast").count()).toBe(0);
    expect(await pane.getByRole("alert").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps the caret where someone types on while the first result arrives", async () => {
  const page = await browser.newPage();
  try {
    await damStream(page);
    const pane = await open(page, "typing");
    const cell = pane.getByRole("article", { name: "Cell 2: beta" });
    const beta = pane.getByRole("textbox", { name: "Code of beta" });
    await page.getByRole("button", { name: /^Run (document|stale)/ }).click();
    await expect.poll(() => cell.getAttribute("data-status")).toBe("current");
    // Until its run is admitted, the selected cell says below its code what it waits for.
    const admit = Promise.withResolvers<void>();
    await page.route(/\/runtime\/runs$/, async (route) => {
      await admit.promise;
      await route.continue();
    });
    await cell.getByRole("button", { name: "beta", exact: true }).press("Enter");
    const node = await beta.elementHandle();
    await beta.fill("20 + 20");
    const saved = page.waitForResponse(/\/save$/);
    await beta.press("Shift+Enter");
    await cell.locator(".nb-reason").waitFor();
    // The result and the end of that note then come in one frame.
    await page.evaluate("window.hold()");
    admit.resolve();
    await saved;
    await expect.poll(() => beta.getAttribute("readonly")).toBeNull();
    await beta.focus();
    await beta.press("End");
    await beta.pressSequentially(" + 1");

    await page.evaluate("window.flow()");
    await cell.locator(".nb-output").waitFor();
    await beta.pressSequentially("23");
    expect(await beta.inputValue()).toBe("20 + 20 + 123");
    expect(
      await beta.evaluate(
        (field, before) => field === before && document.activeElement === field,
        node,
      ),
    ).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

it("never brings back a draft someone discarded", async () => {
  const page = await browser.newPage();
  try {
    const pane = await open(page, "returned");
    const beta = pane.getByRole("textbox", { name: "Code of beta" });
    await beta.fill("const beta = 20;");
    await page.getByRole("link", { name: "All hosts" }).click();
    await page.getByRole("link", { name: /^returned\.js/ }).waitFor();
    await page.goBack();
    await expect.poll(() => beta.inputValue()).toBe("const beta = 20;");
    await beta.press("Escape");
    await expect.poll(() => beta.inputValue()).toBe("const beta = 2;");

    await page.reload();
    await beta.waitFor();
    expect(await beta.inputValue()).toBe("const beta = 2;");
  } finally {
    await page.close();
  }
}, 60_000);

it("runs and saves a cell whose pane closes while the runtime starts", async () => {
  const page = await browser.newPage();
  try {
    const pane = await open(page, "left");
    const beta = pane.getByRole("textbox", { name: "Code of beta" });
    // The host takes its time to start the runtime that the first run needs.
    await page.route(/\/runtime$/, async (route) => {
      await page.waitForTimeout(500);
      await route.continue();
    });
    const starting = page.waitForRequest(/\/runtime$/);
    await beta.fill("const beta = 20;");
    await beta.press("Shift+Enter");
    await starting;
    await page.getByRole("link", { name: "All hosts" }).click();
    await page.getByRole("link", { name: /^left\.js/ }).waitFor();

    await expect
      .poll(() => NodeFs.readFile(NodePath.join(directory, "left.js"), "utf8"), {
        timeout: 10_000,
      })
      .toContain("const beta = 20;");
    await page.getByRole("link", { name: /^left\.js/ }).click();
    await expect.poll(() => beta.inputValue()).toBe("const beta = 20;");
    await expect
      .poll(() =>
        pane.getByRole("article", { name: "Cell 2: beta" }).getAttribute("data-status"),
      )
      .toBe("current");
  } finally {
    await page.close();
  }
}, 60_000);

/** Serves `root` from a process of its own, as `mori serve js` does, until `stop`. */
const serveProcess = async (root: string, state: string, port: number) => {
  const child = NodeChild.spawn(
    "bun",
    [
      NodePath.resolve(import.meta.dirname, "../src/main.ts"),
      "serve",
      "js",
      root,
      "--port",
      String(port),
    ],
    {
      env: { ...process.env, XDG_STATE_HOME: state },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const exited = new Promise<void>((resolve) => {
    child.on("exit", () => resolve());
  });
  const listening = await new Promise<number>((resolve, reject) => {
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      const found = /api +http:\/\/127\.0\.0\.1:(\d+)[\s\S]*Ctrl-C to stop/.exec(
        output,
      );
      if (found !== null) {
        resolve(Number(found[1]));
      }
    });
    void exited.then(() => reject(new Error(`The host exited:\n${output}`)));
  });

  return {
    port: listening,
    stop: () => {
      child.kill();
      return exited;
    },
  };
};

it("opens the document again with its typed code once a stopped host is back", async () => {
  const state = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-restart-"));
  const root = NodePath.join(state, "notebooks");
  await NodeFs.mkdir(root);
  // The last cell has no name, so the host numbers it by its place.
  await NodeFs.writeFile(
    NodePath.join(root, "restart.js"),
    `${source}\n// @cell\nconst delta = 4;\n`,
  );
  const gateway = Scope.makeUnsafe();
  let host = await serveProcess(root, state, 0);
  const page = await browser.newPage();
  try {
    const served = await Effect.runPromise(
      Web.serve({
        port: 0,
        web: inject("web"),
        launchKey: "restart-test",
        stateDir: NodePath.join(state, "marimo"),
      }).pipe(Scope.provide(gateway)),
    );
    await page.goto(served.open);
    await page.getByRole("link", { name: /^restart\.js/ }).click();
    const pane = page.getByRole("region", { name: "Notebook view" });
    const beta = pane.getByRole("textbox", { name: "Code of beta" });
    const delta = pane
      .getByRole("article", { name: /^Cell 4/ })
      .getByRole("textbox", { name: /^Code of/ });
    const status = page.locator(".ws-status-text");
    await beta.fill("const beta = 20;");
    await delta.fill("const delta = 40;");

    await host.stop();
    await expect
      .poll(() => status.textContent(), { timeout: 15_000 })
      .toContain("Host stopped");
    expect(await beta.inputValue()).toBe("const beta = 20;");
    expect(await page.getByRole("combobox", { name: "Host: mori-js" }).count()).toBe(1);
    await beta.fill("const beta = 21;");

    host = await serveProcess(root, state, host.port);
    await expect
      .poll(() => status.textContent(), { timeout: 15_000 })
      .toBe("Live · 4 cells");
    expect(await beta.inputValue()).toBe("const beta = 21;");
    expect(await delta.inputValue()).toBe("const delta = 40;");

    // The draft still starts from the cell the host has, so it runs without a conflict.
    await beta.press("Shift+Enter");
    await expect
      .poll(() => NodeFs.readFile(NodePath.join(root, "restart.js"), "utf8"), {
        timeout: 15_000,
      })
      .toContain("const beta = 21;");
  } finally {
    await page.close();
    await Effect.runPromise(Scope.close(gateway, Exit.void));
    await host.stop();
    await NodeFs.rm(state, { recursive: true, force: true });
  }
}, 90_000);
