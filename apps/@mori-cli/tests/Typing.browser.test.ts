/**
 * C++ cells that run while someone types them, in the production web build in Chromium and
 * WebKit: what follows each key, what stays while the code is broken, and what two people
 * in one cell see.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { implementation as Cpp } from "@mori/cpp/host";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const scope = Scope.makeUnsafe();
const program = [
  "// @cell rate",
  "double rate = 3;",
  "rate",
  "",
  "// @cell twice",
  "rate * 2",
  "",
].join("\n");
/** The same results from a cell that runs longer than a hand takes for the next keys. */
const slow = program.replace(
  "rate = 3;",
  "rate = 3; for (volatile long i = 0; i < 100000000; i++) {}",
);
const engines = { chromium: Playwright.chromium, webkit: Playwright.webkit };
const cases = [
  "follows",
  "ahead",
  "holds",
  "endless",
  "forced",
  "undone",
  "shared",
  "renamed",
  "interrupted",
  "stopped",
  "peer",
  "reloaded",
  "phone",
  "saved",
];
let directory: string;
let launch: string;
const browsers = new Map<string, Playwright.Browser>();

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-typing-"));
  await Promise.all(
    Object.keys(engines).flatMap((engine) =>
      cases.map((name) =>
        NodeFs.writeFile(
          NodePath.join(directory, `${name}-${engine}.cpp`),
          name === "ahead" ? slow : program,
        ),
      ),
    ),
  );
  const web = inject("web");
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* serveHost({
        host: Cpp.host({ root: directory }),
        port: 0,
        discovery: false,
        name: "mori-cpp",
      });

      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "typing-browser-test",
        discover: false,
        hosts: [
          { id: "cpp", name: "C++", engine: "cpp", url: host.api, token: host.token },
        ],
      });
    }).pipe(Scope.provide(scope)),
  );

  launch = served.open;
  await Promise.all(
    Object.entries(engines).map(async ([name, engine]) => {
      browsers.set(name, await engine.launch());
    }),
  );
});

afterAll(async () => {
  await Promise.all([...browsers.values()].map((browser) => browser.close()));
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await NodeFs.rm(directory, { recursive: true, force: true });
});

const wide = { width: 1280, height: 900 };

/** What `watch` noted in a page. */
const notes = (page: Playwright.Page): Promise<Array<string>> =>
  page.evaluate("globalThis.seen");

const mistake = (page: Playwright.Page) => page.locator(".nb-mistake");

/** Puts the caret at an offset of an editor's code. */
const caret = (editor: Playwright.Locator, at: number) =>
  editor.evaluate((element: HTMLTextAreaElement, offset) => {
    element.setSelectionRange(offset, offset);
  }, at);

/** Notes everything a person could see change, apart from the code. */
const watch = async (page: Playwright.Page) => {
  await page.evaluate(() => {
    const seen: Array<string> = [];
    const cells = [...document.querySelectorAll<HTMLElement>(".nb-cell")];
    const look = () => {
      const [first, second] = cells;
      const code = first?.querySelector(".nb-code");
      const style = code ? getComputedStyle(code) : null;
      const text = JSON.stringify({
        first: first?.querySelector<HTMLElement>(".nb-output")?.innerText,
        twice: second?.querySelector<HTMLElement>(".nb-output")?.innerText,
        top: second?.offsetTop,
        color: `${style?.backgroundColor} ${style?.boxShadow}`,
        opacity: [first, second].map(
          (each) =>
            each?.querySelector(".nb-output") &&
            getComputedStyle(each.querySelector(".nb-output") ?? each).opacity,
        ),
      });

      if (seen.at(-1) !== text) {
        seen.push(text);
      }
    };

    look();
    new MutationObserver(look).observe(document, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    Object.assign(globalThis, { seen });
  });

  return {
    /** What the second cell showed, one after the other. */
    results: async () =>
      (await notes(page)).flatMap((note, at, all) => {
        const { twice } = JSON.parse(note);

        return at > 0 && JSON.parse(all[at - 1] ?? "{}").twice === twice
          ? []
          : [String(twice)];
      }),
    count: async () => (await notes(page)).length,
  };
};
describe.each(Object.keys(engines))("in %s", (engine) => {
  const fileOf = (name: string) => `${name}-${engine}.cpp`;

  /** Opens a notebook in a page of its own, with all of it run. */
  const open = async (name: string, viewport = wide) => {
    const browser = browsers.get(engine);

    if (browser === undefined) {
      throw new Error(`${engine} did not start`);
    }
    const page = await browser.newPage({
      viewport,
      hasTouch: viewport.width < 500,
    });

    await page.goto(launch);
    await page.getByRole("link", { name: new RegExp(`^${fileOf(name)}`) }).click();
    const cell = (label: string) =>
      page.locator(".nb-cell", {
        has: page.getByRole("textbox", { name: `Code of ${label}`, exact: true }),
      });
    const editor = page.getByRole("textbox", { name: "Code of rate", exact: true });
    const twice = page.locator(".nb-cell").nth(1).locator(".nb-output");

    await editor.waitFor();
    const run = page.getByRole("button", { name: /^Run (document|stale)/ });

    if (viewport === wide && (await run.isEnabled())) {
      await run.click();
      await expect.poll(() => twice.innerText()).toBe("6");
    }
    /** Puts the caret behind the first `text` in the code. */
    const place = async (text: string) => {
      await editor.click();
      await caret(editor, (await editor.inputValue()).indexOf(text) + text.length);
    };

    return { page, cell, editor, twice, place };
  };

  it("follows every key", async () => {
    const { page, editor, twice, place } = await open("follows");

    try {
      await place("rate = 3");
      const { results } = await watch(page);
      const numbers = ["62", "628", "6282", "62830", "628318"];

      for (const [at, number] of numbers.entries()) {
        await page.keyboard.press("14159".charAt(at));
        await expect.poll(() => twice.innerText()).toBe(number);
      }
      expect(await editor.inputValue()).toBe("double rate = 314159;\nrate");
      expect(await results()).toEqual(["6", ...numbers]);
    } finally {
      await page.close();
    }
  });

  it("never goes back while the hand is ahead of the compiler", async () => {
    const { page, twice, place } = await open("ahead");

    try {
      await place("rate = 3");
      const { results } = await watch(page);

      await page.keyboard.type("14159", { delay: 60 });
      await expect.poll(() => twice.innerText()).toBe("628318");
      const all = ["6", "62", "628", "6282", "62830", "628318"];
      const shown = await results();

      // A later key stops a run that takes long, which leaves its number out.
      expect(shown).toEqual(all.filter((each) => shown.includes(each)));
    } finally {
      await page.close();
    }
  });

  it("changes nothing while the code is broken", async () => {
    const { page, editor, twice, place } = await open("holds");

    try {
      await place("rate = 3");
      const { count } = await watch(page);

      await page.keyboard.type(" + (4 * ", { delay: 80 });
      await mistake(page).waitFor();
      expect(await mistake(page).innerText()).not.toBe("");
      await page.keyboard.type("nope", { delay: 80 });
      await page.waitForTimeout(900);
      // Neither the results, nor their place, nor a color moved.
      expect(await count()).toBe(1);
      expect(await editor.inputValue()).toBe("double rate = 3 + (4 * nope;\nrate");
      for (let at = 0; at < 4; at++) {
        await page.keyboard.press("Backspace");
      }
      await page.keyboard.type("5)", { delay: 80 });
      await expect.poll(() => twice.innerText()).toBe("46");
      await expect.poll(() => mistake(page).count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("goes on from code that never ends", async () => {
    const { page, twice, place } = await open("endless");

    try {
      await place("rate = 3;");
      await page.keyboard.type(" for (;;) {}", { delay: 30 });
      await page.getByText("running…").waitFor();
      expect(await twice.innerText()).toBe("6");
      for (let at = 0; at < 12; at++) {
        await page.keyboard.press("Backspace");
      }
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.type("0");
      await expect.poll(() => twice.innerText()).toBe("60");
    } finally {
      await page.close();
    }
  });

  it("runs a cell as it is when someone asks right after a key", async () => {
    const { page, cell, editor, twice, place } = await open("forced");

    try {
      await place("rate = 3");
      await page.keyboard.type("5");
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect.poll(() => twice.innerText()).toBe("70");
      await expect.poll(() => page.getByText("changed elsewhere").count()).toBe(0);
      // The cell takes no typing while its code goes out whole.
      await expect.poll(() => editor.isEditable()).toBe(true);
      await page.keyboard.type(" oh");
      await page.keyboard.press("ControlOrMeta+Enter");
      await cell("rate").locator(".nb-error").waitFor();
    } finally {
      await page.close();
    }
  });

  it("takes typing back like a plain editor", async () => {
    const { page, editor, twice, place } = await open("undone");

    try {
      await place("rate = 3");
      await page.keyboard.type("7", { delay: 60 });
      await expect.poll(() => twice.innerText()).toBe("74");
      // The caret stays where the person types, also once the document has the code.
      expect(
        await editor.evaluate((element: HTMLTextAreaElement) => element.selectionStart),
      ).toBe("double rate = 37".length);
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => editor.inputValue()).toBe("double rate = 3;\nrate");
      await expect.poll(() => twice.innerText()).toBe("6");
    } finally {
      await page.close();
    }
  });

  it("overwrites nobody when two people type in one cell", async () => {
    // The first one runs the notebook, and the second one finds it run.
    const mine = await open("shared");
    const theirs = await open("shared");

    try {
      await mine.place("rate = 3");
      await mine.page.keyboard.type("1", { delay: 60 });
      await expect.poll(() => theirs.editor.inputValue()).toContain("rate = 31;");
      await expect.poll(() => theirs.twice.innerText()).toBe("62");

      await Promise.all([mine.place("rate = 31"), theirs.place("rate = 31")]);
      await Promise.all([
        mine.page.keyboard.type("22", { delay: 70 }),
        theirs.page.keyboard.type("44", { delay: 90 }),
      ]);
      const code = async ({ editor }: typeof mine) => editor.inputValue();
      const told = ({ page }: typeof mine) =>
        page.getByText("changed elsewhere").count();

      // The last keys of both have been answered by then.
      await mine.page.waitForTimeout(1500);

      // Each has the cell's code, or keeps their own and hears that it changed.
      await expect
        .poll(async () => {
          const [a, b] = await Promise.all([code(mine), code(theirs)]);
          const [tellsA, tellsB] = await Promise.all([told(mine), told(theirs)]);

          return a === b || tellsA + tellsB === 1;
        })
        .toBe(true);
      const [behind] =
        (await told(mine)) > 0 ? [mine] : (await told(theirs)) > 0 ? [theirs] : [];

      if (behind !== undefined) {
        await behind.page.getByRole("button", { name: "Use mine" }).click();
        await expect.poll(() => code(mine)).toBe(await code(behind));
        await expect.poll(async () => code(theirs)).toBe(await code(behind));
        await expect
          .poll(async () => (await told(mine)) + (await told(theirs)))
          .toBe(0);
      }
      // Both show what the code they agree on says, which may still be on its way.
      const rate = Number(/rate = (\d+);/.exec(await code(mine))?.[1]);

      for (const { twice } of [mine, theirs]) {
        await expect.poll(() => twice.innerText()).toBe(String(2 * rate));
      }
    } finally {
      await Promise.all([mine.page.close(), theirs.page.close()]);
    }
  });

  it("keeps the readers of a renamed variable until the person goes to mend them", async () => {
    const { page, twice, place } = await open("renamed");

    try {
      await place("double rate");
      await page.keyboard.type("s", { delay: 60 });
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("End");
      await page.keyboard.type("s", { delay: 60 });
      await expect.poll(() => mistake(page).innerText()).toContain("could not run");
      expect(await twice.innerText()).toBe("6");
      const reader = page.locator("textarea").nth(1);

      await reader.click();
      // The reader keeps its result, and says what it misses now.
      await page
        .locator(".nb-cell")
        .nth(1)
        .getByText("Use of undeclared identifier 'rate'")
        .waitFor();
      expect(await twice.innerText()).toBe("6");
      await caret(reader, 4);
      await page.keyboard.type("s");
      await expect.poll(() => twice.innerText()).toBe("6");
      await expect.poll(() => mistake(page).count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("starts a notebook that never ran, on a phone", async () => {
    const { page, place } = await open("phone", { width: 390, height: 844 });

    try {
      await place("rate = 3");
      await page.keyboard.type("3", { delay: 80 });
      await expect
        .poll(() => page.locator(".nb-cell").nth(1).locator(".nb-output").innerText())
        .toBe("66");
    } finally {
      await page.close();
    }
  });

  it.each(["Interrupt", "Stop runtime"])("rests after %s", async (what) => {
    const { page, twice, place } = await open(
      what === "Interrupt" ? "interrupted" : "stopped",
    );
    const tries: Array<string> = [];

    try {
      await place("rate = 3;");
      await page.keyboard.type(" for (;;) {}", { delay: 30 });
      await page.getByText("running…").waitFor();
      page.on("request", (request) => {
        if (/\/(try|runtime|start)$/.test(new URL(request.url()).pathname)) {
          tries.push(new URL(request.url()).pathname);
        }
      });
      await page.getByRole("button", { name: "Runtime", exact: true }).click();
      await page.getByRole("menuitem", { name: new RegExp(`^${what}`) }).click();
      await expect.poll(() => mistake(page).innerText()).toContain("stopped");
      await page.waitForTimeout(1500);
      // Nobody typed, so nothing goes out and no runtime comes back.
      expect(tries.filter((path) => path.endsWith("/try"))).toEqual([]);
      expect(await twice.innerText()).toBe("6");
    } finally {
      await page.close();
    }
  });

  it("never replaces someone else's code or settings unseen", async () => {
    const { page, editor, place } = await open("peer");
    const other = await open("peer");

    try {
      // A peer's edit reaches the host while a key of mine and ⌘↵ are on their way.
      await other.place("rate = 3");
      await place("rate = 3");
      await other.page.keyboard.type("7");
      await page.keyboard.type("5");
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect
        .poll(async () => {
          const [mine, theirs] = await Promise.all([
            editor.inputValue(),
            other.editor.inputValue(),
          ]);
          const told = await Promise.all(
            [page, other.page].map((each) =>
              each.getByText("Someone else changed this code.").count(),
            ),
          );

          return mine === theirs || told[0] + told[1] === 1;
        })
        .toBe(true);
    } finally {
      await Promise.all([page.close(), other.page.close()]);
    }
  });

  it("marks broken code that a reload brought back", async () => {
    const { page, editor, twice, place } = await open("reloaded");

    try {
      await place("rate = 3");
      await page.keyboard.type(" +", { delay: 80 });
      await mistake(page).waitFor();
      expect(await page.getByText("edited here").count()).toBe(0);
      await page.reload();
      await page.getByText("edited here").waitFor();
      expect(await editor.inputValue()).toBe("double rate = 3 +;\nrate");
      expect(await twice.innerText()).toBe("6");
      await place("rate = 3 +");
      await page.keyboard.type(" 1");
      await expect.poll(() => twice.innerText()).toBe("8");
      expect(await page.getByText("edited here").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("saves what works, and never what does not", async () => {
    const { page, place } = await open("saved");
    const file = NodePath.join(directory, fileOf("saved"));

    try {
      await place("rate = 3");
      await page.keyboard.type("8", { delay: 80 });
      await expect
        .poll(() => NodeFs.readFile(file, "utf8"))
        .toContain("double rate = 38;");
      await page.keyboard.type(" +", { delay: 80 });
      await mistake(page).waitFor();
      await page.waitForTimeout(1500);
      expect(await NodeFs.readFile(file, "utf8")).not.toContain("+");
    } finally {
      await page.close();
    }
  });
});
