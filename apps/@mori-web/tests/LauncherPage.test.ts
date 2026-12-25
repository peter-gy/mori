/** What the list of hosts says when it cannot be read, and how a phone fills it. */
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import * as Gateway from "@mori/view/Gateway";
import type * as Host from "@mori/view/Host";
import { describe, it } from "@effect/vitest";
import { Frame, wide } from "../src/components/Frame.ts";
import { LauncherPage, WaitForCatalogs } from "../src/pages/LauncherPage.ts";

it("says how to get back in after the gateway started again", () => {
  const problem = HtmlLocator.role("alert");
  HtmlScene.start(LauncherPage, { views: [], canRegisterHosts: false })
    .shared(Frame, wide)
    .loadFailed(
      "hosts",
      new Gateway.Unreachable({ message: "The gateway is not answering." }),
    )
    .expect(problem)
    .toHaveText("The gateway is not answering. The list comes back once it does.")
    .loadFailed(
      "hosts",
      new Gateway.SessionRequired({
        message: "Open the launch link the gateway printed.",
      }),
    )
    .expect(problem)
    .toHaveText(
      "The gateway started again and ended this session. Open the launch link the gateway printed.",
    );
});

const link = (name: string) =>
  HtmlLocator.role("link", { name: new RegExp(`^${name}`) });

describe("the launcher of a phone", () => {
  const hosts = ["First", "Second"].map((name) => ({
    id: name.toLowerCase(),
    name,
    url: "http://127.0.0.1:2718/api/marimo/v1",
    source: "gateway",
    engine: "python",
    description: null,
    pid: 1,
  }));
  const catalog = (document: string): Host.Catalog => ({
    phase: "live",
    connection: "connected",
    operations: [],
    projects: [],
    notebooks: [
      {
        id: document,
        name: document,
        path: null,
        project: "p",
        operations: [],
        engines: [],
        runtime: null,
        attachments: [],
        modifiedAt: null,
      },
    ],
  });
  const open = () =>
    HtmlScene.start(LauncherPage, { views: [], canRegisterHosts: false })
      .shared(Frame, { ...wide, compact: true })
      .loaded("hosts", hosts);
  it("lists a host once the ones above it are read, so nothing moves", () => {
    open()
      .loaded("catalogs", { host: "second" }, catalog("late.py"))
      .expect(link("late.py"))
      .toBeAbsent()
      .loaded("catalogs", { host: "first" }, catalog("early.py"))
      .expect(link("early.py"))
      .toExist()
      .expect(link("late.py"))
      .toExist();
  });

  it("goes on without a host that takes too long", () => {
    open()
      .loaded("catalogs", { host: "second" }, catalog("late.py"))
      .resolve(WaitForCatalogs, undefined)
      .expect(link("late.py"))
      .toExist();
  });
});
