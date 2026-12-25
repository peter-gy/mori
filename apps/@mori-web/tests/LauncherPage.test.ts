/** What the list of hosts says when it cannot be read. */
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import * as Gateway from "@mori/view/Gateway";
import { it } from "@effect/vitest";
import { Frame, wide } from "../src/components/Frame.ts";
import { LauncherPage } from "../src/pages/LauncherPage.ts";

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
