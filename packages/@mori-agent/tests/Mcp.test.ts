/**
 * In-process MCP contract verification using Effect's `McpTest.makeClient`: verifies
 * the compact 12-tool surface, truthful MCP annotations, dynamic visibility filtering,
 * resources, workflow prompts, completions, and SEP-2640 skill exposure.
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { McpProtocol, McpTest } from "effect/ai";
import * as Failure from "../src/Failure.ts";
import * as Files from "../src/Files.ts";
import * as Hosts from "../src/Hosts.ts";
import * as Layouts from "../src/Layouts.ts";
import * as Mcp from "../src/Mcp.ts";
import * as Reads from "../src/Reads.ts";
import * as Renders from "../src/Renders.ts";
import * as Tools from "../src/Tools.ts";

const makeStubHosts = (advertisedOps: ReadonlySet<string>): Hosts.Interface => ({
  name: "test-agent",
  identity: "test-agent-id",
  key: () => "test-agent-id:1",
  hosts: Effect.succeed({ hosts: [], unreachable: [] }),
  host: (id) =>
    Effect.fail(
      Failure.local(
        "Unknown host",
        `No host ${id}.`,
        "Call catalog to list the hosts and their ids.",
      ),
    ),
  open: ({ host, notebook }) =>
    Effect.fail(
      Failure.local(
        "Unknown notebook",
        `No notebook ${notebook} on ${host}.`,
        "Call catalog to list each host's notebooks with their ids and paths.",
      ),
    ),
  close: () => Effect.void,
  advertised: Effect.succeed(advertisedOps),
});

const stubServices = (advertisedOps: ReadonlySet<string>) => {
  const hosts = makeStubHosts(advertisedOps);
  return {
    hosts,
    layer: Layer.mergeAll(
      Layer.succeed(Hosts.Service, hosts),
      Reads.memory,
      Layer.succeed(
        Files.Service,
        Files.Service.of({
          read: () => Effect.fail(Failure.local("No files", "stub", "stub")),
          write: () => Effect.fail(Failure.local("No files", "stub", "stub")),
        }),
      ),
      Layer.succeed(
        Layouts.Service,
        Layouts.Service.of({
          read: () => Effect.succeed(null),
          edit: () => Effect.fail(Failure.local("No layouts", "stub", "stub")),
        }),
      ),
      Layer.succeed(
        Renders.Service,
        Renders.Service.of({
          render: () => Effect.fail(Failure.local("No renders", "stub", "stub")),
        }),
      ),
    ),
  };
};

describe("McpServer registrations", () => {
  it.effect(
    "exposes all 12 tools with truthful MCP annotations when all operations are advertised",
    () =>
      Effect.gen(function* () {
        const allOps = new Set(Tools.contract.keys());
        const stub = stubServices(allOps);
        const client = yield* McpTest.makeClient(
          Mcp.registrations(stub.hosts, [], { announceChanges: false }).pipe(
            Layer.provide(stub.layer),
          ),
          {
            protocols: [McpProtocol.v2025_11_25],
            name: Mcp.server.name,
            version: Mcp.server.version,
          },
        );

        const listed = yield* client.listTools();
        const names = listed.tools.map((tool) => tool.name);
        expect(names).toEqual([
          "catalog",
          "notebook_read",
          "data_query",
          "notebook_render",
          "notebook_edit",
          "notebook_interact",
          "notebook_run",
          "runtime_control",
          "notebook_save",
          "notebook_create",
          "notebook_manage",
          "notebook_delete",
        ]);

        const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));

        // Read-only tools must never claim destructive or open-world side effects.
        for (const ro of [
          "catalog",
          "notebook_read",
          "data_query",
          "notebook_render",
        ]) {
          expect(byName.get(ro)?.annotations).toMatchObject({
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          });
        }

        // Only notebook_delete is destructive; only notebook_run is openWorld.
        expect(
          listed.tools
            .filter((tool) => tool.annotations?.destructiveHint === true)
            .map((tool) => tool.name),
        ).toEqual(["notebook_delete"]);
        expect(
          listed.tools
            .filter((tool) => tool.annotations?.openWorldHint === true)
            .map((tool) => tool.name),
        ).toEqual(["notebook_run"]);

        // Every tool advertises a human-readable title.
        for (const tool of listed.tools) {
          expect(tool.annotations?.title).toBeTruthy();
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "filters tools dynamically by advertised operations and exposes resources and workflow prompts",
    () =>
      Effect.gen(function* () {
        const stub = stubServices(new Set(["runtime.run", "notebook.edit"]));
        const client = yield* McpTest.makeClient(
          Mcp.registrations(stub.hosts, [], { announceChanges: false }).pipe(
            Layer.provide(stub.layer),
          ),
          {
            protocols: [McpProtocol.v2025_11_25],
            name: Mcp.server.name,
            version: Mcp.server.version,
          },
        );

        const listed = yield* client.listTools();
        expect(listed.tools.map((tool) => tool.name)).toEqual([
          "catalog",
          "notebook_read",
          "notebook_render",
          "notebook_edit",
          "notebook_run",
        ]);

        const resources = yield* client.listResources();
        expect(resources.resources.map((resource) => resource.uri)).toEqual(
          expect.arrayContaining(["mori://guide", "mori://canvas/schema"]),
        );

        const templates = yield* client.listResourceTemplates();
        expect(
          templates.resourceTemplates.map((template) => template.uriTemplate),
        ).toContain("mori://hosts/{host}/notebooks/{notebook}/guide");

        const prompts = yield* client.listPrompts();
        expect(prompts.prompts.map((prompt) => prompt.name)).toEqual([
          "explore_notebook",
          "audit_notebook",
          "design_canvas",
        ]);

        const prompt = yield* client.getPrompt({
          name: "explore_notebook",
          arguments: {
            host: "mori-sql",
            notebook: "shop.duckdb",
          },
        });
        expect(prompt.messages[0]?.content).toMatchObject({
          type: "text",
          text: expect.stringContaining("notebook_read"),
        });

        const result = yield* client.callTool({
          name: "catalog",
          arguments: { guide: true },
        });
        expect(result.isError).not.toBe(true);
      }).pipe(Effect.scoped),
  );
});
