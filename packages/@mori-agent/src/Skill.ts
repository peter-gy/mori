/**
 * The `mori-notebooks` Agent Skill, generated from the guides the protocol and the
 * running hosts declare.
 *
 * `mori mcp` serves it under the MCP Skills extension, and `mori agent skill <dir>`
 * writes the same files for a harness that installs skills from disk. `SKILL.md` holds
 * the protocol guide and how to start. Each host guide and engine guide is a reference
 * file, so the skill stays short until an agent needs one host's details.
 *
 * @module
 */
import type * as Guide from "@mori/protocol/Guide";
import * as Instructions from "./Instructions.ts";
import type * as Hosts from "./Hosts.ts";

/** The skill's name, which is also its directory. */
export const name = "mori-notebooks";

const fileOf = (guide: Guide.Guide) =>
  `references/${guide.id.replaceAll(/[^a-z0-9.-]/gi, "-")}.md`;

/** The skill's files by path relative to its directory, `SKILL.md` first. */
export function files(
  hosts: ReadonlyArray<Hosts.Host>,
): Readonly<Record<string, string>> {
  const guides = new Map<string, Guide.Guide>();
  for (const host of hosts) {
    for (const guide of host.catalog.state.guides.values()) {
      if (guide.layer !== "project") {
        guides.set(guide.id, guide);
      }
    }
  }
  const references = [...guides.values()].map(
    (guide) => `- [${guide.title}](${fileOf(guide)}), from ${guide.source}`,
  );
  const skill = [
    "---",
    `name: ${name}`,
    "description: Read, edit, run, and arrange notebooks on mori and marimo hosts through the mori MCP tools or `mori agent`. Use when a task names a notebook, a mori host, a SQL, JavaScript, C++, Mojo, Lua, Malloy, Hurl, R, Python, or composite notebook, or the canvas.",
    "---",
    "",
    `# ${Instructions.instructions.title}`,
    "",
    Instructions.instructions.body,
    "",
    "## From a shell",
    "",
    "`mori agent --name <name> <tool> '<json>'` calls the same tools. Choose a name no other agent uses, such as `<task>-<4 random letters>`, and pass it on every call of your session. An edit replaces only what an earlier call under that name read, and a call without a name records nothing.",
    "",
    "## Host and engine guides",
    "",
    "catalog (`guide`) with a notebook returns everything that applies to one notebook, including its project's AGENTS.md and the notebook's own guidance. Read a host's guide here before you work on one of its notebooks.",
    "",
    ...(references.length === 0
      ? ["No host was running when this skill was made."]
      : references),
    "",
  ].join("\n");
  const written = new Map<string, string>([["SKILL.md", skill]]);
  for (const guide of guides.values()) {
    written.set(
      fileOf(guide),
      `# ${guide.title}\n\n_From ${guide.source}_\n\n${guide.body}\n`,
    );
  }
  return Object.fromEntries(written);
}
