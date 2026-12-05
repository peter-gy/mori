import { expect, it } from "@effect/vitest";
import { ProjectId } from "@marimo-team/host-protocol/Schemas";
import * as Instructions from "../src/Instructions.ts";

it("puts the toolkit's instructions before the notebook's guidance", () => {
  const composed = Instructions.compose({
    guides: [
      {
        id: "project:p1",
        layer: "project",
        project_id: ProjectId.make("p1"),
        languages: null,
        source: "AGENTS.md",
        title: "Project p1",
        body: "Round to cents.",
      },
    ],
    projectId: "p1",
    languages: ["sql"],
    notebook: "Keep the totals cell last.",
  });

  expect(composed.sections.map((section) => [section.layer, section.title])).toEqual([
    ["client", "Working with mori notebooks"],
    ["project", "Project p1"],
    ["notebook", "This notebook"],
  ]);
  expect(composed.text).toMatch(
    /^## Working with mori notebooks\n\n_From @mori\/agent_/,
  );
});
