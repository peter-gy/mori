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
    { ...text("engine-lua"), layer: "engine", languages: ["lua"] },
    { ...text("host"), layer: "host", languages: null },
    { ...text("engine-sql"), layer: "engine", languages: ["sql"] },
    project("project-b", "b"),
  ];

  it("layers the host, matching engines, project, and notebook guides in order", () => {
    const composed = Guide.compose({
      guides,
      projectId: "a",
      languages: ["sql", "markdown"],
      notebook: "Use notebook_interact for in_person.",
    });
    expect(composed.sections.map((section) => section.title)).toEqual([
      "host",
      "engine-sql",
      "project-a",
      "This notebook",
    ]);
    expect(composed.text).toContain(
      "_From AGENTS.md_".replace("AGENTS.md", "project-a"),
    );
    expect(composed.text.indexOf("engine-sql body")).toBeLessThan(
      composed.text.indexOf("Use notebook_interact"),
    );
  });

  it("leaves out notebook guidance that is not text", () => {
    const composed = Guide.compose({
      guides: [],
      projectId: null,
      languages: [],
      notebook: { not: "text" },
    });
    expect(composed.sections).toEqual([]);
  });
});
