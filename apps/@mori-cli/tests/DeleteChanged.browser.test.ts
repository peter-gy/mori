/**
 * Deleting and saving a composite document in the production web build while another
 * program changes its file: the person reads what happened and gets through.
 */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { ComposeHost, Engines, Format } from "@mori/compose";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const scope = Scope.makeUnsafe();
let browser: Playwright.Browser;
let directory: string;
let launch: string;

const document = (rate: number) =>
  Format.encode({
    cells: [
      {
        id: Protocol.Schemas.CellId.make("rate"),
        name: "rate",
        code: `%%js\nconst rate = ${rate};`,
      },
    ],
  });
const at = (name: string) => Path.join(directory, "compose", name);

beforeAll(async () => {
  directory = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-delete-browser-"));
  const web = inject("web");
  await Fs.mkdir(Path.join(directory, "compose"));
  await Promise.all(
    ["reload", "launcher", "same", "busy"].map((name) =>
      Fs.writeFile(at(`${name}.mori`), document(2)),
    ),
  );
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* serveHost({
        host: ComposeHost.layer({
          root: Path.join(directory, "compose"),
          state: Path.join(directory, "state"),
          engines: [Engines.js],
        }),
        port: 0,
        discovery: false,
        name: "mori-compose",
      });

      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "delete-browser-test",
        discover: false,
        hosts: [
          {
            id: "compose",
            name: "Composite",
            engine: "compose",
            url: host.api,
            token: host.token,
          },
        ],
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
    await Fs.rm(directory, { recursive: true, force: true });
  }
});

const code = (page: Playwright.Page) =>
  page.getByRole("textbox", { name: "Code of rate" });
const confirm = async (page: Playwright.Page) => {
  await page.getByRole("menuitem", { name: "Delete document" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete document" })
    .click();
};
/** Saves the open document, takes the file's text and deletes the document with it. */
const finish = async (page: Playwright.Page, name: string) => {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Reload the file" }).click();
  await expect.poll(() => code(page).inputValue()).toContain("const rate = 9;");
  await page.getByText("Saved", { exact: true }).waitFor();
  expect(await Fs.readFile(at(name), "utf8")).toBe(document(9));

  await page.getByRole("button", { name: "Document actions" }).click();
  await confirm(page);
  await page.waitForURL((url) => url.pathname === "/");
  await expect
    .poll(() => page.getByRole("link", { name: new RegExp(`^${name}`) }).count())
    .toBe(0);
  expect(await Fs.readdir(Path.dirname(at(name)))).not.toContain(name);
};
const visit = async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(launch);

  return page;
};

it("deletes an open document once its person saw what changed in the file", async () => {
  const page = await visit();
  try {
    await page.getByRole("link", { name: /^reload\.mori/ }).click();
    await code(page).waitFor();
    await Fs.writeFile(at("reload.mori"), document(9));

    await page.getByRole("button", { name: "Document actions" }).click();
    await confirm(page);
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("alert")
      .getByText(/changed on disk/)
      .waitFor();
    expect(await Fs.readFile(at("reload.mori"), "utf8")).toBe(document(9));
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await finish(page, "reload.mori");
  } finally {
    await page.close();
  }
}, 60_000);

it("leads from a refused deletion in the launcher to the document", async () => {
  const page = await visit();
  try {
    const actions = page.getByRole("button", {
      name: "Document actions for launcher.mori",
    });
    await actions.waitFor();
    await Fs.writeFile(at("launcher.mori"), document(9));

    await actions.click();
    await confirm(page);
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("alert")
      .getByText(/changed on disk/)
      .waitFor();
    expect(await dialog.getByRole("button", { name: "Delete document" }).count()).toBe(
      0,
    );
    await dialog.getByRole("link", { name: "Open the document" }).click();
    await code(page).waitFor();

    await finish(page, "launcher.mori");
  } finally {
    await page.close();
  }
}, 60_000);

it("deletes a document whose file was replaced with the same text at once", async () => {
  const page = await visit();
  try {
    const link = page.getByRole("link", { name: /^same\.mori/ });
    await link.waitFor();
    await Fs.writeFile(at("same.new"), document(2));
    await Fs.rename(at("same.new"), at("same.mori"));

    await page.getByRole("button", { name: "Document actions for same.mori" }).click();
    await confirm(page);
    await link.waitFor({ state: "detached" });
    expect(await Fs.readdir(Path.dirname(at("same.mori")))).not.toContain("same.mori");
  } finally {
    await page.close();
  }
}, 60_000);

it("saves over a file that a program writes faster than a person answers", async () => {
  const page = await visit();
  let writing: NodeJS.Timeout | undefined;
  try {
    await page.getByRole("link", { name: /^busy\.mori/ }).click();
    await code(page).waitFor();
    let rate = 10;
    const write = () => Fs.writeFile(at("busy.mori"), document((rate += 1)));
    await write();
    writing = setInterval(() => void write(), 300);

    await code(page).click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText("%%js\nconst rate = 5;");
    await page.keyboard.press("Shift+Enter");
    const dialog = page.getByRole("dialog");
    await dialog
      .getByText("The document's file changed on disk since it was read.")
      .waitFor();
    // The person reads for a second, and the program writes meanwhile.
    await page.waitForTimeout(1000);
    await dialog.getByRole("button", { name: "Save this revision over it" }).click();
    await dialog
      .getByText(/changed again at \d\d:\d\d:\d\d, after you were asked/)
      .waitFor();
    await page.waitForTimeout(1000);
    await dialog
      .getByRole("button", { name: "Save over whatever is there, unseen" })
      .click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("Saved", { exact: true }).waitFor();
  } finally {
    clearInterval(writing);
    await page.close();
  }
}, 60_000);
