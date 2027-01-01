/** The commands agents use: `mori mcp` and `mori agent`. @module */
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as AgentMcp from "@mori/agent/Mcp";
import * as AgentShell from "@mori/agent/Shell";
import { stateDir } from "@mori/core/Discovery";
import * as Http from "@mori/core/Http";
import * as Trace from "@mori/core/Trace";
import { Effect, Layer, Option } from "effect";
import { HttpRouter } from "effect/http";
import type * as Connect from "./Connect.ts";
import * as Credentials from "./Credentials.ts";
import { connection } from "./Connection.ts";
import type { ConnectionFlagValues } from "./Connection.ts";
import { runAsync, untilSignal } from "./Program.ts";
import { UsageError } from "./Usage.ts";
import * as WebBuild from "./WebBuild.ts";

/** The name an agent gave itself, or undefined when it gave none. */
const agentName = ({ name }: { readonly name: Option.Option<string> }) =>
  Option.getOrUndefined(name) || process.env.MORI_AGENT_NAME || undefined;

const resolveAgentOptions = (
  values: ConnectionFlagValues & {
    readonly hosts: ReadonlyArray<string>;
    readonly name: Option.Option<string>;
  },
  flags: Connect.Flags,
) => ({
  url: flags.url,
  token: flags.token,
  only: values.hosts.length > 0 ? values.hosts : undefined,
  name: agentName(values) ?? "agent",
  web: WebBuild.built(),
});

/** The flags both commands take. */
export interface AgentFlags extends ConnectionFlagValues {
  readonly hosts: ReadonlyArray<string>;
  readonly name: Option.Option<string>;
}

/** `mori mcp`, until its client or a signal ends it. */
export const mcp = (
  config: AgentFlags & {
    readonly http: boolean;
    readonly port: number;
    readonly mcpTokenFile: Option.Option<string>;
    readonly printToken: boolean;
  },
) =>
  Effect.gen(function* () {
    const flags = yield* connection(config);
    const agentOptions = resolveAgentOptions(config, flags);
    const tokenFile = Option.getOrUndefined(config.mcpTokenFile);
    if (config.http) {
      const credential = yield* runAsync(() =>
        Credentials.mcp(
          tokenFile === undefined ? undefined : NodePath.resolve(tokenFile),
        ),
      );
      yield* untilSignal(
        "mcp",
        Effect.gen(function* () {
          const context = yield* Effect.context<never>();
          const web = yield* Effect.acquireRelease(
            Effect.sync(() =>
              HttpRouter.toWebHandler(
                AgentMcp.layerHttp(agentOptions).pipe(
                  Layer.provideMerge(Layer.succeedContext(Trace.observers(context))),
                ),
              ),
            ),
            ({ dispose }) => Effect.promise(dispose),
          );
          const { origin } = yield* Http.listen(
            Http.nodeListener(
              Http.guard(
                {
                  handler: (request) => web.handler(request),
                  dispose: web.dispose,
                },
                credential.token,
              ),
            ),
            { port: config.port },
          );
          const url = `${origin}/mcp`;
          process.stdout.write(
            [
              `mori mcp listening on ${url}`,
              "",
              `  token file  ${credential.path}`,
              ...(config.printToken ? [`  token       ${credential.token}`] : []),
              "",
              "Clients send the token as `Authorization: Bearer <token>`. To register the server with Claude Code:",
              "",
              `  claude mcp add --transport http mori ${url} --header "Authorization: Bearer $(cat ${Credentials.quoted(credential.path)})"`,
              "",
            ].join("\n"),
          );
          return yield* Effect.never;
        }),
      );
      return;
    }
    if (tokenFile !== undefined || config.printToken) {
      return yield* Effect.fail(
        new UsageError("--mcp-token-file and --print-token require --http."),
      );
    }
    yield* untilSignal(
      "mcp",
      Layer.launch(AgentMcp.layer(agentOptions)).pipe(
        // The client ends the session by closing standard input.
        Effect.raceFirst(
          Effect.callback<void>((resume) => {
            process.stdin.once("end", () => resume(Effect.sleep("200 millis")));
          }),
        ),
      ),
    );
  });

/** `mori agent`, one call of a tool. */
export const agent = (config: AgentFlags & { readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const flags = yield* connection(config);
    const options = resolveAgentOptions(config, flags);
    const name = agentName(config);
    const call = AgentShell.run(
      {
        ...options,
        identity: `${options.name}-shell`,
        // Each agent name keeps its own reads, so one agent's read never vouches for another's edit.
        reads:
          name === undefined
            ? undefined
            : NodePath.join(
                NodePath.dirname(stateDir()),
                "mori",
                "agent-reads",
                `${encodeURIComponent(name)}.json`,
              ),
      },
      config.args,
    );
    // A signal closes the renderer's browser, which removes its profile.
    const stopped = yield* untilSignal(
      "agent",
      Effect.map(call, (outcome) => {
        (outcome.ok ? process.stdout : process.stderr).write(outcome.output);
        if (!outcome.ok) {
          process.exitCode = 1;
        }
      }),
    );
    if (stopped !== undefined) {
      // The call has no answer, so its status says which signal ended it, as a shell does.
      process.exitCode = 128 + NodeOs.constants.signals[stopped];
    }
  });
