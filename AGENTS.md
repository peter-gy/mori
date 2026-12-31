# Development

## Principles

mori serves reactive documents in many languages over the marimo host protocol, and it
explores how far that model reaches. [Principles](docs/principles.md) defines the model
and says where new behavior belongs. Read it before you change a contract, an extension,
an engine, a runtime, or a view, and hold the change to its closing questions.

A reactive document is a set of cells together with the results of running them. It is an
API that programs read, change, run, and follow, and a file is one way to store it. It
exists without a runtime, it names no language, and every view of it is one of many. The
protocol calls it a notebook. Write document in prose, and keep the protocol's words in
code and on the wire.

- The host owns the cells, the kept results, and everything else that clients share.
  Clients ask with operations, and learn what happened from events.
- Publish facts, such as what an execution read. Clients derive judgments from them, such
  as whether a result is outdated.
- Answer the caller in the response. Tell everyone what changed on the stream.
- List what a client may do as operations. Read what is possible now from the state.
- Name the version a request was made for, and fail when it is gone.
- Keep a trial inside the runtime. An alternative that somebody wants to look at is
  another document.
- Give every language the same rules for what runs, what is skipped, and what is outdated.
- Let an engine's abilities follow from the functions it implements.
- Say only what was established, in results, errors, and summaries.
- Add to the shared contract when existing records and operations cannot express the need.

When a change does not fit, look for the fact, the owner, or the document it is missing.

## Setup

Install Git and [pixi](https://pixi.sh/latest/#installation), then run setup:

```sh
pixi run setup
```

[pixi.toml](pixi.toml) pins the toolchain, and [pixi.lock](pixi.lock) resolves it for
macOS and Linux: Bun, Node.js, uv, Hurl, and R with the packages the R host and its
examples use. Run every command through `pixi run`, either a task that mirrors a
[package.json](package.json) script, such as `pixi run test-pure`, or any command, such
as `pixi run bunx vp lint --fix <path>`. pixi.toml is the one place a tool's version
lives, so change the version there and run `pixi lock`. The `check` environment leaves
out R for jobs that never start an R worker, and the `all` environment adds Mojo, whose
tests are skipped without it: `pixi run -e all test-integration`.

Setup fetches the GitHub revision in the `marimo` field in [package.json](package.json),
builds marimo's host protocol and client packages with the pnpm version that checkout
declares, copies them into [vendor](vendor/), and installs workspace dependencies.

Setup also builds the compiler of the C++ engine into `vendor/cpp`, from a pinned release
of FTLC and the patches in [compiler](packages/@mori-cpp/compiler). To change the compiler,
apply the patches to a checkout of that release with one commit each, change the commit a
fix belongs to, and write the patches again with `git diff`. [cpp.ts](scripts/cpp.ts)
builds the result and pins its SHA-256, which is the same on every machine. After a change
it names the new one.

## Local marimo checkout

Run setup with `MARIMO_CHECKOUT` to build the vendored packages from a local checkout.

```sh
MARIMO_CHECKOUT=../marimo pixi run setup
```

Setup installs the upstream workspace dependencies it needs and regenerates the host
protocol and client build outputs in that checkout. Use a dedicated checkout for
parallel builds. Setup warns if its revision differs from the GitHub pin in
[package.json](package.json). Update the pin with the checkout's `git rev-parse HEAD`
when mori adopts a newer protocol, and refresh [marimo.uv.lock](scripts/marimo.uv.lock)
with `pixi run uv lock --project <checkout>` and a copy of the checkout's `uv.lock`.
Setup puts that lock in the checkout it fetches, because marimo keeps no lock of its
own and resolving its Python dependencies afresh depends on the day. Configure the source in [marimo.ts](scripts/marimo.ts).

## Host protocol

mori implements the marimo [host protocol](https://github.com/marimo-team/marimo/blob/main/protocols/host/spec.md).
Read the spec and the endpoint descriptions in the vendored
[host protocol package](vendor/host-protocol/) before changing observable behavior.
The [mori protocol guide](docs/protocol/guide.md) covers what mori adds, all of it as
host API extensions with their specs and conformance tests under
`packages/@mori-protocol/extensions`. State a requirement in a spec with MUST, SHOULD,
or MAY, and give each MUST a test. A pure test compares the contract with
`packages/@mori-protocol/openapi.json`, so record a deliberate change with the command
the failure names and review the difference as part of the change. Carry data that belongs to a core object inside that
object's record, as a table travels in its output's mimebundle, so no client depends
on the order records arrive in.
marimo's reference host lives in `marimo/_core` and `marimo/_server/host` of the
selected checkout, and its conformance suite in `protocols/host/conformance`. When
the spec leaves a choice open, match the reference host so clients see the same
behavior from both.

## Effect

Before writing Effect code, read the [installed Effect
guide](packages/@mori-core/node_modules/effect/AGENTS.md) completely. Follow its
relevant links and consult the package's [source](packages/@mori-core/node_modules/effect/src)
for APIs. Use the installed version's guidance rather than examples from other versions.

## Generated code

Follow generated-file headers back to their sources, change the source, and
regenerate the output. See [setup.ts](scripts/setup.ts) for how vendored marimo
code is prepared.

## Making a package

Before creating a package, consider where the behavior belongs, what responsibility
the package would own, and what complexity it would hide from callers. We want
deep modules that do substantial work through small, coherent interfaces. Callers
should be able to use a module without learning its internal structure or
coordinating its implementation details. If the proposed interface exposes most
of that complexity, rethink the design before extracting it.

An engine belongs in its own package that depends on
[@mori/core](packages/@mori-core/README.md). Its `src/index.ts` declares it as an
`Engine` that browsers may import, and its `src/host.ts` runs it, usually through
`Cells.implement`. Register it with one line in
[Engines.ts](packages/@mori-compose/src/Engines.ts), from which the composite host,
the CLI, and the web app derive what they know about it. [Write an
engine](docs/engines/guide.md) walks through one. Keep protocol state, ordering, and
HTTP behavior in the core so every host shares them. A host API
extension that only some hosts serve, such as `mori.sql`, belongs to the host package
that offers it, which passes its handlers to the core as a
[feature](packages/@mori-core/README.md#serve-a-feature-beside-the-core-routes).

A custom view is an
[Effect UI](https://github.com/Effect-TS/effect/tree/main/ai-docs/src/90_ui)
component registered with `View.define` from [@mori/view](packages/@mori-view/README.md).
Views read the live notebook models in `@mori/view` and style themselves with
[@mori/design](packages/@mori-design/README.md), so they never talk to a host
directly. Before writing a component, read the "Building user interfaces with
`effect/ui`" section of `apps/@mori-web/node_modules/effect/AGENTS.md`, then the
basics guide it links and the guide for the task at hand.

## The package for other repositories

Other repositories install the host and client modules as one package named `mori`, from a
commit of the `package` branch. [docs/package.md](docs/package.md) is its guide and ships
as its README, so links in it have to be absolute.

```sh
pixi run package
```

[package.ts](scripts/package.ts) compiles the modules of `HEAD` and commits the result to
the local `package` branch, with the source commit in the message. The checkout has to be
clean. It prints the dependency line for consumers. The commit follows the last one fetched
from `origin`, and it is that one while the content stays the same. The branch only moves
forward. When it holds a commit that `origin` lacks, such as a package made to test a
change, rename or delete it first.

`modules` in that file is the list of public modules. Adding one is a decision about what
other repositories may depend on. The build refuses an import of a package that consumers
would lack, so a public module that needs a new dependency also needs a decision that every
consumer installs it. [package.integration.test.ts](scripts/package.integration.test.ts)
installs the package with pnpm the way an application does.

To release, wait until the change is merged, and package `main` on top of what is
published. The fetch fails before the first release, when there is nothing to follow.
Consumers then move their pin to the new commit. Never force the push, because consumers
have pinned the earlier commits.

```sh
git fetch origin package:refs/remotes/origin/package
pixi run package
git push origin package
```

## Agent toolkit

[@mori/agent](packages/@mori-agent/README.md) serves `mori mcp` (stdio and Streamable HTTP), `mori agent`, and the web app's WebMCP tools from one toolkit, defined in [Tools.ts](packages/@mori-agent/src/Tools.ts) and implemented in [Handlers.ts](packages/@mori-agent/src/Handlers.ts). A tool with several jobs takes one required field tagged on `kind`, and a call does one of them. Each `variant` of that field declares the operations it needs, and that declaration is the only one: it decides when the tool is offered and refused, and it types the operations the handler gets from `permit`. [Operations.ts](packages/@mori-agent/src/Operations.ts) sends them, and nothing else in a handler can reach a host. Loading `Tools.ts` fails when an operation of `ClientApi` has no variant, so give a new operation a variant of the tool with its intent before you consider a new tool.

`Tools.ts` states what each MCP hint means, and a tool's hints have to hold for all of its variants. [Tools.test.ts](packages/@mori-agent/tests/Tools.test.ts) checks them over every variant, with the schema clients receive. Give a variant that would force a stronger hint to the tool that already carries it. An edit answers with the `undo` that puts back what it replaced, so a new kind of edit needs one in [Undo.ts](packages/@mori-agent/src/Undo.ts), with a `base` that says what the edit left there. The test also sorts every operation of the contract by what it replaces, so give a new one its place there.

An agent reads every tool's input before its first call. Keep descriptions to a line, put workflows in guides and MCP prompts, and list a large shape of the contract through [Inputs.ts](packages/@mori-agent/src/Inputs.ts), which says it briefly and decodes to the contract's schema. An edit replaces only what the agent read: [Reads.ts](packages/@mori-agent/src/Reads.ts) keeps what it read, for one agent at a time, and [revisions.ts](packages/@mori-agent/src/internal/revisions.ts) decides what a read and an accepted edit let it change next. An agent without a session names the etag of what it replaces, so `notebook_read` has to show one for whatever an edit replaces. The whole listing stays under 22,000 bytes, which [Agent.integration.test.ts](apps/@mori-cli/tests/Agent.integration.test.ts) checks. Give a schema an `identifier` only when the listing uses it twice, since one used once is shorter in place. A call waits through [Runs.ts](packages/@mori-agent/src/Runs.ts), so all its waits share one budget. Cover handlers in [Handlers.test.ts](packages/@mori-agent/tests/Handlers.test.ts), what MCP clients see in [Mcp.test.ts](packages/@mori-agent/tests/Mcp.test.ts), and whole sessions in [Agent.integration.test.ts](apps/@mori-cli/tests/Agent.integration.test.ts). `Handlers.ts` loads in the browser bundle, reaching the machine only through the services that [Local.ts](packages/@mori-agent/src/Local.ts) and [Browser.ts](packages/@mori-agent/src/Browser.ts) provide. [WebMcp.browser.test.ts](apps/@mori-cli/tests/WebMcp.browser.test.ts) drives the page's tools through `@w3c/webmcp-polyfill` and Chromium's own WebMCP.

Keep every result short enough for a terminal to show whole, because a harness cuts a long one and the agent may then fail to parse it. A read that can grow with the notebook returns an overview first, such as `notebook_read`'s line per cell or `data_query` (`schema`)'s relation names, and the details only for what the agent names, through `Digest.page`, which names what did not fit in `more` for the next call. Leave out a field that would say nothing. Measure the largest demo notebooks' default reads when you change what a read returns.

`notebook_render` shows an agent what the web shows of a cell, a frame, or the canvas, through the endpoint of [@mori/render](packages/@mori-render/README.md), which the gateway serves to the web app and an agent calls in its own process. Keep outputs drawable on a server: a host that can show an output more simply than as HTML, such as a chart as SVG or a Markdown cell as its source, sends that form beside the HTML in a marimo mimebundle made with `@mori/protocol/Bundle`, and a new kind of output is an entry in `Media.Kinds` rather than code in a host. Cover renders that need a browser through the endpoint in [Render.browser.test.ts](apps/@mori-cli/tests/Render.browser.test.ts), with checks on an image's size and colors rather than on pixels.

Reach a host on this machine through [LocalHosts.ts](packages/@mori-core/src/LocalHosts.ts), whose hosts have a `fetch` and no token. It checks the host's discovery record before every request, so a stream that connects again does not hand the token to a program that took over the port.

A host declares what agents need to know about its notebooks as a `Guide` from [@mori/protocol/Guide](packages/@mori-protocol/src/extensions/guide.ts), declared by the engine's `guides.host` and passed to `Host.make({ guides })` by its host. The declaration's `guides.cells` is the guide a composite host publishes for the engine's cells. Agents read guides through `catalog` (`guide`), and `notebook_read` leads with the sections an agent has not read yet. Write guides from what you see when you drive the host through `mori agent`, and keep each one short enough to read in one pass.

## Lint

`pixi run check` lints with [@cloudflare/oxlint-config](https://github.com/cloudflare/oxlint-config)
through `lint.extends` in [vite.config.ts](vite.config.ts), with type-aware rules and
type checking. Fix findings in the code. Run `vp lint --fix <path>` with one path per
call, then `vp fmt`.

Start the README with one clear sentence explaining what the package does,
followed by a small usage example with the imports and setup someone needs to
try it. Add only the context needed to use the module correctly. The
[core README](packages/@mori-core/README.md) shows this structure.

Write connected prose in complete sentences that explain purpose and behavior.
Avoid choppy fragments, repetitive phrasing, em dashes, and colon-led lists in
explanatory prose. Keep implementation details and reference documentation in
the source rather than cataloging exports in the README. Read nearby docstrings
before editing, and document non-obvious behavior rather than the design
conversation or what the code already says.

Follow the [Deno and JSR documentation conventions](https://jsr.io/docs/writing-docs).
Begin every public module with a JSDoc description and an `@module` tag. Document
exported symbols and their public properties and methods where they are defined.
Start each comment with a single-line sentence describing what the symbol means
or does, then explain further in a separate paragraph when needed. Document
defaults, missing values, and other behavior callers need to understand without
repeating the TypeScript types. Use `@example` for examples and `{@link ...}` for
related symbols.

See [Notebook.ts](packages/@mori-core/src/Notebook.ts) for examples of module and
function documentation.

## Imports

Prefer namespace imports for library functions: `NodeFs.readFile`,
`NodeCrypto.createHash`, and `Vitest.test`. Keep Effect's module imports (`Effect`,
`Stream`, `Layer`, etc.): they already provide namespaces. Direct type imports are
fine.

Use flat module exports, as in [Host.ts](packages/@mori-core/src/Host.ts).

```ts
export interface Interface {
  readonly notebook: (id: string) => Effect.Effect<Notebook.Interface, NotFoundProblem>;
}

export class Service extends Context.Service<Service, Interface>()("@mori/core/Host") {}

export const layer = (options: Options = {}) => Layer.effect(Service, make(options));
```

```ts
import { Effect } from "effect";
import * as Host from "@mori/core/Host";

const program = Effect.gen(function* () {
  const host = yield* Host.Service;
  const notebook = yield* host.notebook("n1");
});
```

## Type safety

Prefer code the compiler can verify. When a typing limitation requires opting out
of a check, follow Rust's `SAFETY` convention by explaining why the operation is
valid and which assumptions the author and reviewer must verify. Keep the
suppression local and use `@ts-expect-error` so the compiler reports when it is
no longer needed.

```ts
// SAFETY: a receipt is stored under its fingerprint, which covers the
// operation, so every request that reaches it shares the reply and error types.
// @ts-expect-error The map erases the reply and error types.
const shared: Deferred.Deferred<A, E> = remembered.reply;
```

## Tests

Test through the boundary a consumer depends on: the host's operations and event
streams, the HTTP API, or the files discovery writes. The
[mock backend](packages/@mori-core/tests/MockBackend.ts) runs scripted cells, so a
test can produce runs, inputs, failures, and crashes without an engine. Use
`it.live` when a test waits on real time and `TestClock` when it controls time.

A test file's suffix picks its Vitest project in [vite.config.ts](vite.config.ts),
and each project runs as its own CI job. Name the file after the heaviest boundary
it crosses.

| Suffix                  | Project       | Boundary                                                                   | Case / hook timeout | Files at once | Coverage |
| ----------------------- | ------------- | -------------------------------------------------------------------------- | ------------------- | ------------- | -------- |
| `*.test.ts`             | `pure`        | In process: scripted backends, injected fetch, rendered scenes, temp files | 5 / 10 s            | 2             | yes      |
| `*.integration.test.ts` | `integration` | Real engines, worker runtimes, HTTP listeners, CLI processes, marimo       | 30 / 60 s           | 1             | no       |
| `*.browser.test.ts`     | `browser`     | Playwright Chromium against live hosts                                     | 60 / 120 s          | 1             | no       |

No project retries, so a case has to pass on its first attempt. Give every case its
own root directory, notebook, and runtime, and stop what it started in a finalizer
that also runs when an assertion fails. Assert on the output the contract names,
such as a table's cells or a run's outcome, rather than on text anywhere on the page.

CI runs Check, the pure tests, host conformance, and shards of the models, the
integration tests and the browser tests on separate runners. The `CI passed` job, which
needs every other job, is the one status to require. It also checks across the
integration shards that the live Python suite ran. `--shard` splits a project by the
per-file durations in [durations.json](scripts/durations.json), so each shard gets about
the same work. Run one shard locally the way CI does, and refresh the durations from a
CI run's reports after adding a slow file or when the shards drift apart:

```sh
pixi run bunx vp test run --project integration --shard 2/3
gh run download <run> --pattern 'tests-*' --dir .cache/reports
pixi run bun scripts/shard.ts .cache/reports/*/tests.xml
```

The browser project builds the production web app once per run in
[bundle.ts](apps/@mori-cli/tests/bundle.ts), and each file serves it from
`inject("web")`. When a case fails, [pages.ts](apps/@mori-cli/tests/pages.ts) prints what
its pages showed, with their failed requests and errors.

[Simulation.test.ts](packages/@mori-clients/tests/Simulation.test.ts) plays random
sequences against the real host, its files, and real clients on one virtual clock:
people edit, run, save, move and delete while replies get lost, streams break, the disk
fills, another program writes the files, and the host's process dies. Each seed always
plays out the same way. The pure tests play a few, so after a change to the core or the
clients play many more. CI plays seeds 1 to 500. A failure names its seed and the
shortest steps that still fail, with everything that happened.

```sh
MORI_SIM_SEEDS=1-500 pixi run bunx vp test run --project pure packages/@mori-clients/tests/Simulation.test.ts
```

When you add an operation or a way to fail, give the simulation a step for it in
[World.ts](packages/@mori-clients/tests/simulation/World.ts), and a promise it checks in
[Promises.ts](packages/@mori-clients/tests/simulation/Promises.ts), in the words of the
person who relies on it. Then break the operation once and play 500 seeds. If they all
pass, either no step reaches the mistake or no promise covers it.

## Commits and PRs

Commits and pull requests help people understand what the code alone cannot
convey, so clear, thoughtful writing is an essential part of the work.

Walls of text and lists of edits leave the reader to work out what matters.
Take the time to think clearly about what the person or agent reading your
commit or PR needs to understand, then organize your explanation around those ideas.

Use a short imperative title. Explain motivation, non-obvious tradeoffs, and
new capabilities, with length proportional to what needs explaining. A title
alone can suffice.

Avoid section templates and routine testing reports.
Discuss testing when the approach changes or a result matters to the reviewer.
Interleave code snippets or pseudocode with prose when they make a new interface,
its usage, or a behavior change easier to understand.

## Verifying state machines

Lifecycles that cross an `await`, a timer, a retry, or another owner have specs at
`packages/<package>/specs/<Machine>.tla.ts`. A spec is a TypeScript program that
[tla-ts](https://github.com/aidenybai/tla-ts) turns into TLA+ and runs through every
order its steps can take. [Cache.tla.ts](packages/@mori-render/specs/Cache.tla.ts) is a
complete example, with the property test that holds it to the code in
[Cache.test.ts](packages/@mori-render/tests/Cache.test.ts). tla-ts is pinned in
[scripts/package.json](scripts/package.json) and runs on Node only.

- An exported function that changes the spec's variables is an action, one indivisible
  step of the code. tla-ts calls it with every value of its parameters' types.
- An exported function without parameters that returns a boolean is a rule, checked in
  every state. `@always`, `@eventually` and `@leadsTo` state rules about steps and
  progress, and `@fair` marks an action that is sure to run once it can.
- An action that calls `process.exit()` marks the states where stopping is right. Any
  other state that no action changes is a deadlock.

The module comment says what the spec stands for, and
[verify.ts](scripts/verify.ts) holds it to that:

```ts
/**
 * The render cache in @mori/render's Cache: requests for the same picture share one
 * computation.
 *
 * @covers packages/@mori-render/src/Cache.ts#make.leave 8f0c2a417be95d36
 * @bounds two requests, two pictures, memory and disk hold one picture
 * @omits budgets in bytes, which trim as the count does
 * @mutation stopsForOthers waitingHasAComputation a request that leaves stops nothing
 *   others wait for
 * @module
 */
const variant = "none" as "none" | "stopsForOthers";
```

| Tag                             | Meaning                                                                                                                                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@covers <file>#<symbol>`       | A declaration the spec describes, with the fingerprint `--sync` records. Name the declarations around it where its name is not unique, as in `make.leave`. Without a symbol it covers the whole file. |
| `@bounds`, `@omits`             | How far the check looks, and what the model leaves out and why that is safe.                                                                                                                          |
| `@mutation <name> <rule> <why>` | A guard of the code. With `variant` set to the name, the spec drops the guard and has to break that rule, or `deadlock`. `<why>` says what the code does thanks to the guard. Every rule needs one.   |
| `@finding <name> <rule> <why>`  | A limit of the code that we keep. The variant shows it by breaking the rule, and `<why>` says why the limit is acceptable.                                                                            |
| `@tier full`                    | The spec runs only with `--full`, as CI does on `main`, and on a pull request that changes the spec. To widen single bounds there, put them behind `const tier = "quick" as "quick" \| "full"`.       |

```sh
pixi run verify                                   # every spec, its variants, and drift
pixi run verify packages/@mori-render/specs/Cache.tla.ts
pixi run verify --variant stopsForOthers packages/@mori-render/specs/Cache.tla.ts
pixi run verify-drift                             # only compares covered code, in a second
```

The exit status is 1 when a spec, a variant or a fingerprint failed, and 2 when
something could not run, such as a spec that does not compile. CI requires 0.

### Write a spec

1. Find the state: values that must change together, a check before an `await` and an
   act after it, a queue entry or cache that outlives what it was made for. Name the
   actors that race over it, and the faults: a lost reply, a crash, an interrupt.
2. State each rule as a promise to whoever relies on it, such as
   `cancelledRunNeverReachesBackend`. Then write one action per indivisible step, with
   each guard copied from the code and the name of the function it comes from.
3. Return early from an action that has nothing to do, and call `process.exit()` only in
   an action that does nothing else. `@constraint` is refused, since it hides what lies
   past it. Put the bound into a guard.
4. Stay under about 10,000 states and 10 seconds with two actors and small bounds. A
   variable that no rule and no action reads can be left out of a `@view`.
5. Give every guard a mutation. A mutation that breaks nothing means that the guard is
   redundant or that the spec cannot see what it is for. Find out which.
6. A rule that only its own mutation can break proves nothing. Compute each observation
   from the state, outside the branch that `variant` guards, so that any other path that
   breaks the rule is noticed too. `verify` refuses a rule whose text reads `variant`, or
   with a part that holds whatever happens until a variant changes what it reads, and
   names the way from `variant` to it. `node scripts/verify.ts --probe <spec>` goes
   further and takes minutes. It drops each condition of each action in turn and lists
   the rules that no such change breaks, for you to read.
7. Cover every guard that a mutation names with a `@covers`. Drift reports no change to
   code that no tag names.
8. Read the spec against the code once more and record the fingerprints with
   `node scripts/verify.ts --sync <spec>`.
9. Drive the real module and the spec with the same generated commands, using
   `it.effect.prop` from `@effect/vitest`, and compare what both show after each step.
   Import the spec after `vi.resetModules()` so that each run starts afresh.

A spec can import a module of the code, so that tla-ts checks the shipped transitions.
Keep Effect out of what it imports, apart from types. Each check compiles the import
again, the variants included, which adds about 2 seconds for `effect/Option`, 12 for
`effect/Effect` and 45 for the `effect` barrel.

Use a spec where steps of several actors interleave. Check a pure function with a test
that loops over every small input instead, as
[Graph.test.ts](packages/@mori-core/tests/Graph.test.ts) and
[Plan.test.ts](packages/@mori-compose/tests/Plan.test.ts) do, and compare it with the
rule written another way. tla-ts can check a small numeric module directly, but it skips
parameters with branded ids and is too slow for code built on maps and sets.

### Read a failure

A broken rule comes with the calls that lead to it and the variables each one changed.
Replay them against the real code as a test, through the boundary a consumer uses: Host
operations and the event stream, HTTP, real files, or the calls a backend receives. If
the test fails, fix the code where the state is owned and keep the test. If it passes,
the spec is wrong about the code, so correct the spec.

Do not weaken a rule, narrow a type, or shrink a bound to get a pass.

| Failure                                  | What to do                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `changed since the spec was checked`     | Read the declaration against the spec, update the spec where the code changed, then run `--sync`.     |
| A mutation breaks nothing, or other rule | Restore what the spec saw before. Pick another rule only if that rule is what the guard is for.       |
| `no longer reproduces the limit`         | The code improved. Let the spec take that path without the variant, and drop the `@finding`.          |
| An action `never changes anything`       | Widen the bounds or fix its guard, since nothing after it was checked.                                |
| `then only ... can run`                  | A deadlock that repeated writes hide. Return early from those actions, then treat it as any deadlock. |

## Checks

```sh
pixi run check
pixi run knip
pixi run format
pixi run verify
pixi run test              # every project in turn
pixi run test-pure
pixi run test-coverage     # pure, with V8 coverage
pixi run test-integration  # needs MARIMO_CHECKOUT for the Python tests
pixi run test-browser      # needs `bunx playwright install chromium webkit` in apps/@mori-cli
pixi run conformance r     # one host against marimo's conformance suite
```
