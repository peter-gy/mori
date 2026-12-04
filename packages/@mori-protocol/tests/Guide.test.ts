import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@marimo-team/host-protocol/Schemas";
import * as Guide from "../src/features/guide.ts";

const guide = (
  id: string,
  layer: Guide.Layer,
  languages: ReadonlyArray<string> | null,
  projectId: string | null = null,
): Guide.Guide => ({
  id,
  layer,
  project_id: projectId === null ? null : ProjectId.make(projectId),
  languages,
  source: id,
  title: id,
  body: `${id} body`,
});

describe("Guide.compose", () => {
  const guides = [
    guide("project-a", "project", null, "a"),
    guide("engine-lua", "engine", ["lua"]),
    guide("host", "host", null),
    guide("engine-sql", "engine", ["sql"]),
    guide("project-b", "project", null, "b"),
  ];

  it("layers the protocol, host, matching engines, project, and notebook guides in order", () => {
    const composed = Guide.compose({
      guides,
      projectId: "a",
      languages: ["sql", "markdown"],
      notebook: "Use binding_commit for in_person.",
    });
    expect(composed.sections.map((section) => section.title)).toEqual([
      Guide.protocol.title,
      "host",
      "engine-sql",
      "project-a",
      "This notebook",
    ]);
    expect(composed.text).toContain(
      "_From AGENTS.md_".replace("AGENTS.md", "project-a"),
    );
    expect(composed.text.indexOf("engine-sql body")).toBeLessThan(
      composed.text.indexOf("Use binding_commit"),
    );
  });

  it("leaves out notebook guidance that is not text", () => {
    const composed = Guide.compose({
      guides: [],
      projectId: null,
      languages: [],
      notebook: { not: "text" },
    });
    expect(composed.sections).toHaveLength(1);
  });
});
