import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@marimo-team/host-protocol/Schemas";
import * as Guide from "../src/extensions/guide.ts";

const text = (id: string) => ({ id, source: id, title: id, body: `${id} body` });
const project = (id: string, projectId: string): Guide.Guide => ({
  ...text(id),
  layer: "project",
  project_id: ProjectId.make(projectId),
});

describe("Guide.compose", () => {
  const guides: ReadonlyArray<Guide.Guide> = [
    project("project-a", "a"),
    { ...text("host"), layer: "host", engines: null },
    { ...text("sql-cells"), layer: "host", engines: ["sql"] },
    { ...text("lua-cells"), layer: "host", engines: ["lua"] },
    { ...text("js-cells"), layer: "host", engines: ["js"] },
    project("project-b", "b"),
  ];

  it("puts the host's guides for the cells first, as published, then project and notebook", () => {
    const composed = Guide.compose({
      guides,
      projectId: "a",
      engines: ["js", "sql", "md"],
      notebook: "Use notebook_interact for in_person.",
    });
    expect(composed.sections.map((section) => section.title)).toEqual([
      "host",
      "sql-cells",
      "js-cells",
      "project-a",
      "This notebook",
    ]);
    expect(composed.text).toContain(
      "_From AGENTS.md_".replace("AGENTS.md", "project-a"),
    );
    expect(composed.text.indexOf("sql-cells body")).toBeLessThan(
      composed.text.indexOf("Use notebook_interact"),
    );
  });

  it("leaves out notebook guidance that is not text", () => {
    const composed = Guide.compose({
      guides: [],
      projectId: null,
      engines: [],
      notebook: { not: "text" },
    });
    expect(composed.sections).toEqual([]);
  });
});
