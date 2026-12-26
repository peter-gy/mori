/**
 * A simulated world: one host over real files, clients that use it through a faulty
 * network, and an editor that changes the files behind the host's back.
 *
 * Everything that could happen in more than one order waits for {@link World.step} to
 * choose it: requests, answers and events on the {@link Wire}, file system calls on the
 * {@link Disk}, and time on the test clock. Between two steps the program runs until it
 * can do nothing more, so a list of steps always plays out the same way.
 *
 * @module
 */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as Edit from "../../src/Edit.ts";
import { Client } from "../../src/Client.ts";
import type { NotebookClient, Problem, Result } from "../../src/Client.ts";
import * as Session from "../../src/Session.ts";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as DocumentFile from "@mori/core/DocumentFile";
import * as FileHost from "@mori/core/FileHost";
import * as Files from "@mori/core/Files";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import type * as Records from "@mori/core/Records";
import type * as MockBackend from "@mori/core/testing/MockBackend";
import * as Observed from "@mori/core/testing/Observed";
import type { Fiber } from "effect";
import {
  Clock,
  Duration,
  Effect,
  Exit,
  Layer,
  Result as Outcome,
  Scope,
  Stream,
  Supervisor,
} from "effect";
import type { TestClock } from "effect/testing";
import * as Disk from "./Disk.ts";
import * as Engine from "./Engine.ts";
import * as History from "./History.ts";
import * as Promises from "./Promises.ts";
import * as Wire from "./Wire.ts";

const token = "simulated-token";
const url = `http://127.0.0.1:2718${Protocol.basePath}`;
const signature = "# simulated notebook";
const extension = ".mock";

const format = {
  extension,
  encode: (content: DocumentFile.Content) => DocumentFile.encode(signature, content),
  decode: (text: string) => DocumentFile.decode(signature, text),
};

/** What stays the same while a world runs. */
export interface Setting {
  /** How many removals and custom events the host replays, and how many events it holds. */
  readonly history: number;
  readonly backlog: number;
  /** How long the engine takes to start, stop and analyze, in milliseconds. */
  readonly delay: number;
  /** Whether the first notebook has a runtime from the beginning. */
  readonly started: boolean;
  /** Whether the engine leaves it to the host to see that a run failed. */
  readonly terse: boolean;
}

/** What a client does. */
export type Action =
  | "run"
  | "edit"
  | "save"
  | "create"
  | "delete"
  | "move"
  | "start"
  | "cancel"
  | "interrupt"
  | "stop"
  | "restart"
  | "execute"
  | "ask"
  | "show"
  | "look"
  | "reply"
  | "commit"
  | "emit"
  | "configure"
  | "read"
  | "editFromRead"
  | "type"
  | "again"
  | "open"
  | "close"
  | "rename"
  | "createNotebook"
  | "deleteNotebook";

/** What goes wrong. */
export type Fault =
  | "lose"
  | "loseReply"
  | "deaf"
  | "giveUp"
  | "cut"
  | "cutWithin"
  | "end"
  | "stall"
  | "twice"
  | "gateway"
  | "diskFull"
  | "crashEngine"
  | "resetEngine"
  | "stopHost"
  | "killHost";

/** One thing that happens. A step that fits nothing in the world does nothing. */
export type Step =
  | { readonly _tag: "Flow"; readonly count: number }
  | { readonly _tag: "Deliver"; readonly pick: number }
  | { readonly _tag: "Wait"; readonly ms: number }
  | {
      readonly _tag: "Act";
      readonly client: number;
      readonly action: Action;
      readonly a: number;
      readonly b: number;
    }
  | { readonly _tag: "Fault"; readonly fault: Fault; readonly pick: number }
  | {
      readonly _tag: "Outside";
      readonly how: "write" | "replace" | "delete" | "guide";
      readonly pick: number;
      /** With more than 0, it lands within a save, after this many of its file calls. */
      readonly after: number;
    };

/** A promise of the program that did not hold, with everything that led there. */
class Broken extends Error {}

/** Items by index, whatever the index. */
const at = <A>(items: ReadonlyArray<A>, index: number): A | undefined =>
  items[index % items.length];

/** Lets the event loop turn once. */
const turn = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

const busy = () => process.getActiveResourcesInfo().includes("Immediate");

/** The cells a file starts with. */
const cells = (...codes: ReadonlyArray<string>) =>
  codes.map((code, index) => ({
    id: Protocol.Schemas.CellId.make(`c${index + 1}`),
    code,
    name: "_",
    config: {},
  }));

/** The code of the one cell a new document has. */
const blank = "let z = 1";

/** The text of a new document's file. */
const fresh = format.encode({ cells: cells(blank), appConfig: {} });

/** One client with the page it shows. */
interface Person {
  readonly name: string;
  readonly client: Client;
  readonly catalog: Session.HostSession;
  page: Page | null;
  /** What it read a while ago, as an agent that thinks before it edits. */
  read: { readonly id: string; readonly state: Session.NotebookState } | null;
  /** The last request that got no definite answer, to send once more. */
  uncertain: (() => void) | null;
  /** The requests they still wait for, which they can give up on. */
  readonly asking: Set<AbortController>;
}

interface Page {
  readonly session: Session.NotebookSession;
  readonly id: string;
  /** The checker of its events. */
  readonly checks: ReturnType<typeof History.check>;
  /**
   * Where in the stream the page began to follow without a gap, and the events people
   * published that it showed since.
   */
  followed: { readonly from: number; readonly events: Array<string> } | null;
}

/** A host with what it runs on, from its start to its end. */
interface Life {
  readonly number: number;
  readonly app: Http.WebHandler;
  readonly scope: Scope.Closeable;
  /** The host once it began to serve. */
  readonly host: Host.Interface | null;
  readonly engines: Map<string, MockBackend.Instance>;
}

/** A save the host confirmed. */
interface Saved {
  readonly history: History.History;
  readonly version: number;
  /** How many contents the files had had when the confirmation arrived. */
  readonly after: number;
}

/** A content a notebook file had. */
interface Content {
  readonly path: string;
  readonly text: string;
  readonly etag: string;
  readonly by: "host" | "outside";
}

/** Plays steps in one world. */
export class World {
  readonly #clock: TestClock.TestClock;
  readonly #setting: Setting;
  readonly #disk: Disk.Disk;
  readonly #wire: Wire.Wire;
  readonly #observed = Observed.make();
  readonly #people: Array<Person> = [];
  readonly #trace: Array<string> = [];
  readonly #broken: Array<string> = [];
  /** Every notebook any host had, by id. */
  readonly histories = new Map<string, History.History>();
  /** What the engine of each notebook got and reported, by notebook. */
  readonly #ledgers = new Map<string, Engine.Ledger>();
  /** What the files held, oldest first. */
  readonly #contents: Array<Content> = [];
  readonly #files = new Map<string, string>();
  /** How many calls the disk had answered when the files were last looked at. */
  #seen = -1;
  /** The notebooks that a person chose to save over whatever is there. */
  readonly #conceded = new Set<History.History>();
  /** What another program wrote and replaced itself, or a person chose to save over. */
  readonly #replaced = new Set<string>();
  readonly #saves: Array<Saved> = [];
  readonly #fibers = new Set<Fiber.Fiber<unknown, unknown>>();
  #life: Life | null = null;
  #lives = 0;
  #ending: Promise<void> | null = null;
  #token = 0;
  /** Requests of people that have no outcome yet. */
  #waiting = 0;
  /**
   * How often people asked for runs, and for each event. Asking again counts, since a
   * request goes out anew once its page showed that the last one landed.
   */
  #runs = 0;
  readonly #emits = new Map<string, number>();
  /** When someone last asked to stop, restart or delete each document. */
  readonly #ends = new Map<string, number>();
  /** The preparations that a stop dropped. */
  readonly #dropped: Array<{
    readonly engine: Engine.Ledger;
    readonly index: number;
  }> = [];
  /** The runtimes people were told are stopped. */
  readonly #halted = new Set<string>();
  /** The documents whose file another program deleted. */
  readonly #orphans = new Set<string>();
  /**
   * Those of them that nobody has asked to save since, and that no save was on its way to
   * then, so they hold no file at all.
   */
  readonly #fileless = new Set<string>();
  /** The saves without a definite answer, which may still reach the host. */
  readonly #saving = new Set<{ readonly id: string }>();
  /** The paths whose file another program deleted. */
  readonly #emptied = new Set<string>();
  /** The paths where people asked for a new document. */
  readonly #creations = new Set<string>();
  /** Private files a killed host or a full disk may leave. */
  #excused = 0;

  constructor(root: string, clock: TestClock.TestClock, setting: Setting) {
    // A timer waits whole milliseconds, as the system's do, so time never has a fraction.
    this.#clock = {
      ...clock,
      sleep: (duration) =>
        clock.sleep(Duration.millis(Math.ceil(Duration.toMillis(duration)))),
    };
    this.#setting = setting;
    this.#disk = new Disk.Disk(root);
    this.#wire = new Wire.Wire(
      () => clock.currentTimeMillisUnsafe(),
      (error) => {
        this.#breaks(
          `the host cannot answer: ${error instanceof Error ? error.stack : String(error)}`,
        );
      },
    );
  }

  // ---- telling ----------------------------------------------------------

  #say(line: string): void {
    const now = Math.round(this.#clock.currentTimeMillisUnsafe());
    // The host names the time a file changed at, which is the system's.
    const timeless = line.replaceAll(/\d\d:\d\d:\d\d/g, "hh:mm:ss");
    this.#trace.push(`${String(now).padStart(7)} ${timeless}`);
  }

  /** Notes promises that did not hold. The step that broke them reports them. */
  #breaks(...found: ReadonlyArray<string>): void {
    for (const line of found) {
      this.#say(`BROKEN ${line}`);
      this.#broken.push(line);
    }
  }

  #report(): void {
    if (this.#broken.length > 0) {
      throw new Broken(
        `${this.#broken.join("\n")}\n\nWhat happened, by virtual milliseconds:\n${this.#trace.join("\n")}`,
      );
    }
  }

  // ---- running ----------------------------------------------------------

  /** Lets the program run until only a step can move it on. */
  async #settle(): Promise<void> {
    let turns = 0;

    // A turn runs every microtask, so work goes on only in what the event loop holds.
    do {
      await this.#disk.answered();
      await turn();
      turns += 1;

      if (turns > 20_000) {
        this.#breaks("the program never comes to rest");
        break;
      }
    } while (busy() || this.#disk.running > 0);
    this.#look();
    this.#report();
  }

  /** Moves the clock on, stopping at each time something waits for. */
  async #pass(ms: number): Promise<void> {
    const end = this.#clock.currentTimeMillisUnsafe() + ms;

    for (;;) {
      const next = this.#clock.stateUnsafe().sleeps[0]?.[0];
      const now = next === undefined || next > end ? end : next;
      await Effect.runPromise(this.#clock.setTime(now));
      this.#wire.expire();
      await this.#settle();

      if (now >= end) {
        return;
      }
    }
  }

  /** What can happen next without time passing, oldest first. */
  #deliveries(): Array<Wire.Delivery> {
    return [
      ...this.#wire.deliveries(),
      ...this.#disk.calls.map((call) => ({
        label: `disk: ${call.label}`,
        deliver: call.release,
      })),
    ];
  }

  async #deliver(delivery: Wire.Delivery | undefined): Promise<void> {
    if (delivery === undefined) {
      return;
    }
    this.#say(delivery.label);
    delivery.deliver();
    await this.#settle();
  }

  // ---- host -------------------------------------------------------------

  /** Writes the first files, starts the host, and has everyone open a notebook. */
  async begin(people: number): Promise<void> {
    this.#write("a.mock", cells("let x = 1", "use x\nshow a", "print hi"), "outside");
    // One file is just like that of a new document.
    this.#write("b.mock", cells(blank), "outside");
    Disk.mount(this.#disk);
    this.#start();
    await this.#settle();

    for (let index = 0; index < people; index += 1) {
      const name = `p${index + 1}`;
      const client = new Client(url, {
        fetch: this.#wire.fetch(name),
        token,
        sessionId: name,
        clock: this.#clock,
      });
      this.#people.push({
        name,
        client,
        catalog: new Session.HostSession(client),
        page: null,
        read: null,
        uncertain: null,
        asking: new Set(),
      });
    }
    await this.#flow(400);
    for (const person of this.#people) {
      this.#open(person, 0);
    }
    await this.#flow(400);
    if (this.#setting.started) {
      this.#act({ _tag: "Act", client: 0, action: "start", a: 0, b: 0 });
      await this.#settle();
      await this.#flow(400);
      // The engine prepares and then starts, each of which takes its delay.
      await this.#pass(this.#setting.delay);
      await this.#flow(400);
      await this.#pass(this.#setting.delay);
      await this.#flow(400);
      this.#act({ _tag: "Act", client: 0, action: "run", a: 0, b: 2 });
      await this.#settle();
      await this.#flow(400);
    }
    this.#trace.length = 0;
    this.#say("begins");
  }

  #start(): void {
    const { root } = this.#disk;
    const engines = new Map<string, MockBackend.Instance>();
    const number = (this.#lives += 1);
    let built: Host.Interface | null = null;
    const supervisor: Supervisor.Supervisor = {
      onStart: (fiber) => this.#fibers.add(fiber),
      onEnd: (fiber) => this.#fibers.delete(fiber),
      onBlock: () => {},
      onUnblock: () => {},
    };
    const serving = Layer.effectDiscard(
      Effect.gen({ self: this }, function* () {
        const host = yield* Host.Service;
        built = host;
        yield* FileHost.serve({
          host,
          project: "p1",
          root,
          formats: [format],
          cells: cells(blank),
          backend: (context, save) => this.#engine(engines, number, context, save),
        });
      }),
    );
    const services = Layer.mergeAll(
      Layer.succeed(Clock.Clock, this.#clock),
      Layer.succeed(Supervisor.Supervisor, supervisor),
    );
    const app = Http.toWebHandler(
      serving.pipe(
        Layer.provideMerge(
          Host.layer({
            history: this.#setting.history,
            backlog: this.#setting.backlog,
          }),
        ),
        Layer.provideMerge(services),
      ),
      { token, context: this.#observed.context },
    );
    this.#life = {
      number,
      app,
      scope: Scope.makeUnsafe(),
      get host() {
        return built;
      },
      engines,
    };
    this.#wire.handler = app.handler;
    this.#say("the host starts");
  }

  /** The scripted engine of one notebook, which tells the world what reaches it. */
  #engine(
    engines: Life["engines"],
    life: number,
    context: Backend.Context,
    save: NonNullable<Backend.Backend["save"]>,
  ) {
    const { delay, terse } = this.#setting;
    const history = new History.History(context.notebookId, life, () =>
      this.#clock.currentTimeMillisUnsafe(),
    );
    const ledger = new Engine.Ledger();
    this.histories.set(history.id, history);
    this.#ledgers.set(history.id, ledger);

    return Effect.gen({ self: this }, function* () {
      const { backend, instance } = yield* Engine.make(context, {
        ledger,
        save,
        delay,
        terse,
        breaks: (line) => this.#breaks(line),
      });

      if (instance !== undefined) {
        engines.set(context.notebookId, instance);
      }

      return {
        ...backend,
        runCells: (run: Backend.CellRun) =>
          Effect.suspend(() => {
            const asked = run.cellIds.map(
              (id) => [id, run.document.cells.get(id)?.code ?? null] as const,
            );
            this.#breaks(...history.receive(run.runId, JSON.stringify(asked)));

            return backend.runCells(run);
          }),
        execute: (run: Backend.CodeRun) =>
          Effect.suspend(() => {
            this.#breaks(...history.receive(run.runId, run.code));

            return backend.execute?.(run) ?? Effect.void;
          }),
      };
    });
  }

  /** Follows the notebooks the host listed since the last look. */
  #follow(): void {
    const life = this.#life;

    if (life === null || life.host === null) {
      return;
    }
    const { host } = life;

    for (const history of this.histories.values()) {
      if (
        history.life !== life.number ||
        history.revisions.length > 0 ||
        host.record(history.id) === undefined
      ) {
        continue;
      }
      // Following takes the lock and reading does not, so both are one step here: the
      // snapshot is what the stream would open with.
      const record = host.record(history.id);
      const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
        Effect.runPromiseExit(Scope.provide(effect, life.scope));

      history.see({ event: "notebook", data: { notebook: record } });
      // Its file may have gone while the engine loaded.
      if (history.path !== null && !NodeFs.existsSync(this.#at(history.path))) {
        this.#orphans.add(history.id);
      }
      void run(
        Effect.gen({ self: this }, function* () {
          const notebook = yield* host.notebook(history.id);
          const document = yield* notebook.document;

          for (const cell of document.cells.values()) {
            history.see({
              event: "cell",
              data: { cell: Document.cellRecord(document, cell) },
            });
          }
          this.#breaks(
            ...history.see({
              event: "document",
              data: { document: Document.record(document) },
            }),
            ...history.see({ event: "ready", data: {} }),
          );
          yield* host.follow(history.id, (written: Records.Written) => {
            const broken = history.see(written);
            if (broken.length > 0) {
              this.#breaks(...broken.map((line) => `host stream: ${line}`));
            }
          });
        }),
      );
    }
  }

  /**
   * Ends the host in order, as a signal does. Its connections stay open meanwhile, so
   * clients hear its last answers, or close at once.
   */
  #stop(connected: boolean): void {
    const life = this.#life;

    if (life === null) {
      return;
    }
    this.#say(`the host stops${connected ? "" : " and closes its connections"}`);
    this.#life = null;
    if (!connected) {
      this.#wire.drop();
    }
    this.#ending = life.app.dispose().then(async () => {
      await Effect.runPromise(Scope.close(life.scope, Exit.void));
      this.#wire.leave();
      this.#ending = null;
      this.#say("the host has stopped");
    });
  }

  /** Ends the host at once, so nothing it was doing goes on. */
  async #kill(): Promise<void> {
    if (this.#life === null) {
      return;
    }
    this.#say("the host is killed");
    this.#excused += 1;
    this.#disk.die();
    this.#stop(false);

    // Nothing of a dead process runs. Its fibers only have to go away here.
    for (let waited = 0; this.#ending !== null; waited += 1) {
      await this.#settle();
      if (this.#ending !== null) {
        await this.#pass(1000);
      }
      if (waited > 120) {
        this.#breaks("the killed host never lets go");
        this.#report();
      }
    }
    this.#disk.dead = false;
  }

  // ---- files ------------------------------------------------------------

  #at(path: string): string {
    return NodePath.join(this.#disk.root, path);
  }

  /** The notebook files under the root, with their text. */
  #texts(): Map<string, string> {
    return new Map(
      NodeFs.readdirSync(this.#disk.root)
        .filter((name) => name.endsWith(extension) && !name.startsWith("."))
        .map((name) => [name, NodeFs.readFileSync(this.#at(name), "utf8")]),
    );
  }

  #write(
    path: string,
    content: ReadonlyArray<Protocol.CellInput>,
    by: "outside",
    replace = false,
  ): void {
    const text = format.encode({ cells: content, appConfig: {} });

    if (replace) {
      NodeFs.writeFileSync(this.#at("outside.txt"), text);
      NodeFs.renameSync(this.#at("outside.txt"), this.#at(path));
    } else {
      NodeFs.writeFileSync(this.#at(path), text);
    }
    this.#files.set(path, text);
    this.#contents.push({ path, text, etag: etagOf(text), by });
  }

  /** Notices what the host did to the files, and checks that it may. */
  #look(): void {
    this.#follow();

    if (this.#disk.done === this.#seen) {
      return;
    }
    this.#seen = this.#disk.done;
    const texts = this.#texts();

    for (const [path, text] of texts) {
      const before = this.#files.get(path);

      if (before === text) {
        continue;
      }
      let etag: string;

      try {
        etag = etagOf(text);
      } catch (error) {
        // A file a create has not written yet is empty, and no save shows one.
        if (text !== "" || before !== undefined) {
          this.#breaks(`${path} is not a whole notebook: ${String(error)}`);
        }
        continue;
      }
      if (
        before !== undefined &&
        [...this.#conceded].some(({ paths }) => paths.has(path))
      ) {
        this.#replaced.add(before);
      }
      this.#files.set(path, text);
      // A move takes the file as it is, with what another program wrote in it.
      const outside = this.#contents.some(
        (content) => content.etag === etag && content.by === "outside",
      );
      this.#contents.push({
        path,
        text,
        etag,
        by: outside && !this.#known(etag) ? "outside" : "host",
      });
      this.#say(`${path} now holds ${this.#versionOf(etag)}`);
    }

    for (const path of this.#files.keys()) {
      if (!texts.has(path)) {
        this.#files.delete(path);
        this.#say(`${path} is gone`);
      }
    }
  }

  /** Whether any host had a document with this content. */
  #known(etag: string): boolean {
    return [...this.histories.values()].some(({ revisions }) =>
      revisions.some((revision) => revision.etag === etag),
    );
  }

  #versionOf(etag: string): string {
    for (const history of [...this.histories.values()].reverse()) {
      const revision = history.revisions.findLast((entry) => entry.etag === etag);

      if (revision !== undefined) {
        return `v${revision.version} of ${history.path}`;
      }
    }
    return `unknown ${etag}`;
  }

  // ---- people -----------------------------------------------------------

  /** New code, which no other code repeats except for one kind. */
  #code(kind: number): string {
    const n = (this.#token += 1);

    switch (kind % 12) {
      case 0:
        return `let x = ${n}`;
      case 1:
        return `let y = ${n}\nuse x`;
      case 2:
        return `use x\nshow ${n}`;
      case 3:
        return `print ${n}\nsleep 40\nshow ${n}`;
      case 4:
        return `ask name?\nshow ${n}`;
      case 5:
        return `fail ${n}`;
      case 6:
        return `sleep 400\nprint ${n}`;
      case 7:
        return `sleep 30000\nprint ${n}`;
      case 9:
        return `show big ${n}`;
      case 10:
        return `show table ${n}\nsleep 900\nshow table ${n} again`;
      case 11:
        return `let x = ${n}\nsleep 40\nshow ${n}`;
      default:
        return "show same";
    }
  }

  #open(person: Person, pick: number): void {
    const listed = [...person.catalog.state.notebooks.values()].toSorted((a, b) =>
      String(a.path) < String(b.path) ? -1 : 1,
    );
    const notebook = at(listed, pick);

    if (notebook === undefined) {
      return;
    }
    this.#close(person);
    const { id } = notebook;
    const session = new Session.NotebookSession(person.client.notebook(id));
    const checks = History.check();
    const page: Page = { session, id, checks, followed: null };
    person.page = page;
    this.#say(`${person.name} opens ${notebook.path}`);
    let connected = false;

    session.subscribe((event) => {
      const { state } = session;
      if (event === null) {
        if (state.status === "connecting" && connected) {
          connected = false;
          checks.reconnect();
        }
        connected ||= state.status === "connected";
      } else {
        this.#breaks(
          ...checks.see(event).map((line) => `${person.name} sees: ${line}`),
        );
        if (event.event === "reset") {
          page.followed = null;
        } else if (event.event === "ready") {
          page.followed ??= { from: History.positionOf(event.id), events: [] };
        } else if (event.event === "custom") {
          page.followed?.events.push(JSON.stringify(event.data.custom.data));
        }
      }
      this.#breaks(
        ...this.#shows(state).map((line) => `${person.name} shows: ${line}`),
      );
    });
  }

  /** What is wrong with the notebook a page shows. */
  #shows(state: Session.NotebookState): Array<string> {
    if (state.phase === "snapshot" || state.document === null) {
      return [];
    }
    const built = History.etagWith(state.document, state.cells);

    return built === state.document.etag
      ? []
      : [`cells of another revision than document ${state.document.version}: ${built}`];
  }

  #close(person: Person): void {
    person.page?.session.close();
    person.page = null;
  }

  /** Sends a request and checks what the person is told against what the host did. */
  #ask<A, P>(
    person: Person,
    what: string,
    send: (signal: AbortSignal) => Promise<Result<A, P>>,
    told: (outcome: Result<A, P>, attempts: number) => void = () => {},
  ): void {
    let attempts = 0;
    const attempt = () => {
      attempts += 1;
      this.#say(`${person.name} asks: ${what}`);
      this.#waiting += 1;
      const patience = new AbortController();
      person.asking.add(patience);
      void send(patience.signal).then(
        (outcome) => {
          person.asking.delete(patience);
          this.#waiting -= 1;
          this.#say(
            `${person.name} hears: ${what}: ${outcome.ok ? outcome.status : `${outcome.status} ${JSON.stringify(outcome.problem).slice(0, 160)}`}`,
          );
          if (!outcome.ok && outcome.status >= 500) {
            person.uncertain = attempt;
            const problem = JSON.stringify(outcome.problem);

            if (outcome.status === 500 && !problem.includes("ENOSPC")) {
              this.#breaks(`${person.name} was told that the host failed: ${problem}`);
            }
          }
          told(outcome, attempts);
        },
        (error: unknown) => {
          person.asking.delete(patience);
          this.#waiting -= 1;
          person.uncertain = attempt;
          this.#say(`${person.name} never learns: ${what}: ${String(error)}`);
        },
      );
    };
    attempt();
  }

  /** Notes what a person was told that is not so. */
  #wrong(person: Person, what: string, found: ReadonlyArray<string>): void {
    this.#breaks(...found.map((line) => `${person.name} was told of ${what}: ${line}`));
  }

  /** Edits, and checks that the host has the edit if it says so and lacks it if not. */
  #edit(
    person: Person,
    page: Page,
    state: Session.NotebookState,
    changes: ReadonlyArray<Edit.Change>,
    what: string,
    code?: string,
  ) {
    const planned = Edit.plan(state, Edit.read(state), changes);

    if (Outcome.isFailure(planned)) {
      return;
    }
    const history = this.histories.get(page.id);
    this.#ask(
      person,
      what,
      (signal) => page.session.client.edit(planned.success.changes, { signal }),
      (outcome) => {
        if (history === undefined) {
          return;
        }
        if (outcome.ok) {
          const { version } = outcome.data.document;

          this.#wrong(
            person,
            what,
            Promises.edited(
              history,
              { requestId: outcome.requestId, version },
              planned.success.changes,
            ),
          );
        } else if (
          code !== undefined &&
          code !== "show same" &&
          outcome.status < 500 &&
          this.#life?.number === history.life
        ) {
          // The refusal answers the last request with this code. An earlier one whose
          // outcome the person never learned may have landed under a key of its own, and
          // a host that started since does not know what the last one did.
          const quoted = JSON.stringify(code);
          const key = this.#wire.sent.findLast(({ body }) =>
            body.includes(quoted),
          )?.key;

          if (history.revisions.some((revision) => revision.key === key)) {
            this.#breaks(
              `${person.name} was refused ${quoted}, which the host applied`,
            );
          }
        }
      },
    );
  }

  #save(
    person: Person,
    page: Page,
    choice: number,
    decisions?: Record<string, string>,
  ): void {
    const { document } = page.session.state;

    if (document === null) {
      return;
    }
    const history = this.histories.get(page.id);

    /** How many contents the files had had when the person last pressed save. */
    let written = 0;
    /** The version the page showed when the person last pressed save. */
    let shown = document.version;
    /** What was saved then, which the host asks about until someone reloads the file. */
    let held = history?.saved;
    const saving = { id: page.id };

    // Saving over a version lets that one go, and no other.
    for (const { text } of this.#contents) {
      if (decisions?.["file"] === Files.overwriting(text)) {
        this.#replaced.add(text);
      }
    }
    if (decisions?.["file"] === Files.overwritingAny && history !== undefined) {
      this.#conceded.add(history);
    }
    this.#ask(
      person,
      `save ${page.session.state.notebook?.path} v${document.version}${decisions === undefined ? "" : ` ${decisions["file"]}`}`,
      (signal) => {
        shown = page.session.state.document?.version ?? shown;
        written = this.#contents.length;
        held = history?.saved;
        this.#fileless.delete(page.id);
        this.#saving.add(saving);

        return page.session.client.save({
          signal,
          ...(choice % 3 !== 0 && { ifMatch: `"${document.etag}"` }),
          ...(decisions !== undefined && { decisions }),
        });
      },
      (outcome) => {
        if (outcome.ok || outcome.status < 500) {
          this.#saving.delete(saving);
        }

        if (outcome.ok) {
          const { saved_etag: saved } = outcome.data.document;
          const revision = history?.revisions.findLast((entry) => entry.etag === saved);

          if (history === undefined || revision === undefined) {
            this.#breaks(`${person.name} was told ${saved} is saved, which never was`);
            return;
          }
          if (
            choice % 3 !== 0 &&
            decisions?.["file"] !== "reload" &&
            saved !== document.etag
          ) {
            this.#breaks(
              `${person.name} saved only the version they read, v${document.version}, and v${revision.version} is saved`,
            );
          }
          if (revision.version < shown) {
            this.#breaks(
              `${person.name} was told that v${shown} is saved, and v${revision.version} is`,
            );
          }
          this.#saves.push({
            history,
            version: revision.version,
            after: this.#contents.length,
          });
        } else {
          const decision = decisionIn(outcome.problem);

          const option = at(decision ?? [], choice);
          const text = this.#files.get(history?.path ?? "");

          if (
            decision !== null &&
            text !== undefined &&
            this.#contents.length === written &&
            etagOf(text) === history?.saved &&
            history.saved === held &&
            // With another document at the path, the file there can be that one's.
            ![...this.histories.values()].some(
              (other) =>
                other !== history &&
                other.life === history.life &&
                other.path === history.path,
            )
          ) {
            this.#breaks(
              `${person.name} was asked about a change to ${history.path} that nobody made`,
            );
          }

          if (option !== undefined && decisions === undefined) {
            this.#save(person, page, choice, { file: option });
          } else if (decision?.includes(Files.overwritingAny) === true) {
            // Their answer came too late, so they have their way or leave it.
            if (choice % 2 === 0) {
              this.#save(person, page, choice, { file: Files.overwritingAny });
            }
          }
        }
      },
    );
  }

  /**
   * What a person does who wants `action` and sees their page: they mostly start a runtime
   * where there is none, and run something before they answer or cancel it.
   */
  #sensible(client: number, action: Action, a: number): Action {
    const state = at(this.#people, client)?.page?.session.state;

    if (state === undefined || a % 5 === 0) {
      return action;
    }
    const stopped = state.runtime === null || state.runtime.state.status === "ended";
    const waiting = [...state.inputs.values()].some(
      ({ status }) => status === "pending",
    );
    const busy = [...state.runs.values()].some(
      (run) => run.state.status !== "completed",
    );

    switch (action) {
      case "run":
      case "execute":
      case "restart":
      case "stop":
      case "interrupt":
      case "commit":
      case "type":
        return stopped ? "start" : action;
      case "look":
        return stopped ? "start" : state.executions.size > 0 ? action : "run";
      case "reply":
        return stopped ? "start" : waiting ? action : "ask";
      case "cancel":
        return stopped ? "start" : busy ? action : "ask";
      default:
        return action;
    }
  }

  #act({ client, action: wish, a, b }: Extract<Step, { _tag: "Act" }>): void {
    const action = this.#sensible(client, wish, a);
    const person = at(this.#people, client);

    if (person === undefined) {
      return;
    }
    if (action === "open") {
      this.#open(person, a);
      return;
    }
    if (action === "createNotebook") {
      // Someone makes a document again whose file went, or a new one.
      const gone = at(
        [...this.#emptied].filter((path) => !this.#files.has(path)),
        a,
      );
      this.#create(person, (b % 3 > 0 ? gone : undefined) ?? `n${a % 3}${extension}`);
      return;
    }
    if (action === "again" && person.uncertain !== null) {
      const again = person.uncertain;
      person.uncertain = null;
      again();
      return;
    }
    const { page } = person;

    if (page === null || page.session.state.status === "closed") {
      this.#open(person, a);
      return;
    }
    const { session } = page;
    const { state } = session;
    const notebook: NotebookClient = session.client;
    const order = state.document?.order ?? [];
    const cell = at(order, a);
    const say = (what: string) => `${what} in ${state.notebook?.path}`;
    const history = this.histories.get(page.id);
    const engine = this.#ledgers.get(page.id);

    if (history === undefined || engine === undefined) {
      return;
    }
    /** Notes that someone asks for the end of what runs. */
    const ends = () =>
      this.#ends.set(
        history.id,
        Math.max(
          this.#ends.get(history.id) ?? 0,
          this.#clock.currentTimeMillisUnsafe(),
        ),
      );
    /** Judges the answer to a request that the host took. */
    const taken =
      <A, P>(
        what: string,
        judge: (data: A, requestId: string | null) => Array<string>,
      ) =>
      (outcome: Result<A, P>) => {
        if (outcome.ok) {
          this.#wrong(person, what, judge(outcome.data, outcome.requestId));
        }
      };

    switch (action) {
      case "again":
        // With nothing to repeat, they send a note and leave as it lands, for next time.
        this.#act({ _tag: "Act", client, action: "emit", a, b });
        this.#wire.tire(person.name, () => {
          this.#say(`${person.name} gives up as the answer arrives`);
          for (const patience of person.asking) {
            patience.abort();
          }
        });
        break;
      case "close":
        this.#say(`${person.name} closes ${state.notebook?.path}`);
        this.#close(person);
        break;
      case "read":
        this.#say(
          `${person.name} reads ${state.notebook?.path} v${state.document?.version}`,
        );
        person.read = { id: page.id, state };
        break;
      case "run": {
        const from = a % Math.max(1, order.length);
        this.#run(person, page, order.slice(from, from + 1 + (b % 3)));
        break;
      }
      case "ask":
      case "show":
      case "execute": {
        const code = this.#code(
          action === "ask" ? 4 : action === "show" ? 9 + ((b >> 2) % 2) : b,
        );
        this.#ask(
          person,
          say("execute"),
          (signal) => {
            this.#runs += 1;
            return notebook.execute({ code, signal });
          },
          taken("execute", ({ origin }) =>
            origin.kind === "code" && origin.code === code
              ? []
              : [`it runs ${JSON.stringify(origin)}`],
          ),
        );
        break;
      }
      case "edit":
      case "editFromRead": {
        const read = action === "edit" ? { id: page.id, state } : person.read;
        const target =
          read === null ? undefined : at(read.state.document?.order ?? [], a);

        if (read !== null && target !== undefined && read.id === page.id) {
          const code = this.#code(b);
          this.#edit(
            person,
            page,
            read.state,
            [{ kind: "replace_cell", cell: { id: target, code } }],
            say(
              `edit ${target} of v${read.state.document?.version} to ${JSON.stringify(code)}`,
            ),
            code,
          );
        }
        break;
      }
      case "type": {
        const held = cell === undefined ? undefined : state.cells.get(cell);

        if (held !== undefined) {
          const code = this.#code(b);
          const { id, etag, name, config } = held;
          const what = say(`type ${JSON.stringify(code)} into ${id}`);

          this.#ask(
            person,
            what,
            (signal) => {
              // The run of code that works, and one of the cells that made room for it.
              this.#runs += 2;

              return notebook.try(id, { base_etag: etag, code }, { signal });
            },
            taken(what, (tried, requestId) =>
              tried.kind === "accepted"
                ? [
                    ...(code.startsWith("fail") ? ["it works, though it fails"] : []),
                    ...Promises.edited(
                      history,
                      { requestId, version: tried.edit.document.version },
                      [
                        {
                          kind: "replace_cell",
                          base_etag: etag,
                          cell: { id, code, name, config },
                        },
                      ],
                    ),
                  ]
                : history.revisions.some(({ key }) => key !== null && key === requestId)
                  ? [`it was ${tried.kind}, and the document has it`]
                  : [],
            ),
          );
        }
        break;
      }
      case "create": {
        const code = this.#code(b);
        const id = `k${this.#token}`;
        this.#edit(
          person,
          page,
          state,
          [
            {
              kind: "create_cell",
              cell: { id, code },
              ...(cell !== undefined && b % 2 === 0 && { after: cell }),
            },
          ],
          say(`create ${id} ${JSON.stringify(code)}`),
          code,
        );
        break;
      }
      case "delete":
        if (cell !== undefined) {
          this.#edit(
            person,
            page,
            state,
            [{ kind: "delete_cell", id: cell }],
            say(`delete ${cell}`),
          );
        }
        break;
      case "move":
        if (order.length > 1) {
          const from = 1 + (a % (order.length - 1));
          this.#edit(
            person,
            page,
            state,
            [
              {
                kind: "set_order",
                order: [...order.slice(from), ...order.slice(0, from)],
              },
            ],
            say(`move by ${from}`),
          );
        }
        break;
      case "configure": {
        const { document } = state;

        if (document !== null) {
          const n = (this.#token += 1);
          const what = say(`configure ${n}`);
          const base = document.app_config_etag;
          const set = { [`note${b % 2}`]: n };
          this.#ask(
            person,
            what,
            (signal) => notebook.configure({ base_etag: base, set }, { signal }),
            taken(what, ({ document: { version } }, requestId) =>
              Promises.configured(history, { requestId, version }, { base, set }),
            ),
          );
        }
        break;
      }
      case "save":
        this.#save(person, page, a);
        break;
      case "start": {
        let asked = 0;
        this.#ask(
          person,
          say("start"),
          (signal) => {
            asked = this.#clock.currentTimeMillisUnsafe();
            return notebook.start({ signal });
          },
          (outcome) => {
            // A stop or deletion can take this long to reach the host.
            const stopped = (this.#ends.get(history.id) ?? -Infinity) > asked - 90_000;

            if (outcome.ok && !history.runtimes.has(outcome.data.id)) {
              this.#wrong(person, "start", ["no page ever shows this runtime"]);
            }
            if (!outcome.ok && outcome.status === 409 && !stopped) {
              this.#wrong(person, "start", ["it was refused, and nobody stopped it"]);
            }
          },
        );
        // They may change their mind while it is being prepared.
        if (b % 4 === 0) {
          this.#act({ _tag: "Act", client, action: "stop", a: 0, b });
        }
        break;
      }
      case "stop": {
        let preparing: ReadonlyArray<number> = [];
        this.#ask(
          person,
          say("stop"),
          (signal) => {
            ends();
            preparing = engine.preparations.flatMap((runtime, index) =>
              runtime === null ? [index] : [],
            );
            return notebook.stop({ signal });
          },
          (outcome) => {
            if (outcome.ok) {
              const { id } = outcome.data;
              this.#halted.add(id);

              if (!engine.stopped.has(id) && engine.started.has(id)) {
                this.#wrong(person, "stop", ["the engine never heard of it"]);
              }
            } else if (outcome.status === 409) {
              // What was still being prepared went with the stop.
              for (const index of preparing) {
                if (engine.preparations[index] === null) {
                  this.#dropped.push({ engine, index });
                }
              }
            }
          },
        );
        break;
      }
      case "restart": {
        let before = new Set<string>();
        this.#ask(
          person,
          say("restart"),
          (signal) => {
            ends();
            before = new Set(engine.started);
            return notebook.restart({ signal });
          },
          taken("restart", ({ id }) =>
            before.has(id) ? ["the runtime is the old one"] : [],
          ),
        );
        break;
      }
      case "interrupt": {
        let before: ReadonlyArray<string> = [];
        this.#ask(
          person,
          say("interrupt"),
          (signal) => {
            before = [...history.runs.keys()];
            return notebook.interrupt({ signal });
          },
          taken("interrupt", () =>
            before.flatMap((id) =>
              history.runs.get(id)?.status === "completed" ? [] : [`run ${id} goes on`],
            ),
          ),
        );
        break;
      }
      case "cancel": {
        const runs = [...state.runs.values()];
        const open = runs.filter((run) => run.state.status !== "completed");
        const run = at(open.length > 0 ? open : runs, a);

        if (run !== undefined) {
          const what = say(`cancel ${run.id}`);
          this.#ask(
            person,
            what,
            (signal) => notebook.cancel({ runId: run.id, signal }),
            taken(what, () => {
              const ended = history.runs.get(run.id);

              return ended?.status === "completed" && ended.outcome !== "succeeded"
                ? []
                : [`the run is ${ended?.status} ${ended?.outcome}`];
            }),
          );
        }
        break;
      }
      case "reply": {
        const inputs = [...state.inputs.values()];
        const input =
          at(
            inputs.filter((entry) => entry.status === "pending"),
            a,
          ) ?? at(inputs, a);

        if (input !== undefined) {
          const value = `v${(this.#token += 1)}`;
          const what = say(`reply ${value} to ${input.id}`);
          this.#ask(
            person,
            what,
            (signal) => notebook.input(input.id, { value }, { signal }),
            (outcome, attempts) => {
              const arrived = engine.answers.get(input.id)?.includes(value) ?? false;

              if (outcome.ok && !arrived) {
                this.#wrong(person, what, ["the cell never got the answer"]);
              }
              if (
                !outcome.ok &&
                outcome.status < 500 &&
                attempts === 1 &&
                this.#life?.number === history.life &&
                arrived
              ) {
                this.#wrong(person, what, ["it was refused, and the cell got it"]);
              }
            },
          );
        }
        break;
      }
      case "commit": {
        const binding = at([...state.bindings.values()], a);

        if (binding !== undefined) {
          const { id, runtime_id, revision, value: before } = binding;
          const value = b % 4 === 0 ? before : (this.#token += 1);
          const what = say(`commit ${JSON.stringify(value)} to ${id}`);
          this.#ask(
            person,
            what,
            (signal) =>
              notebook.commitBinding(id, { runtime_id, revision, value }, { signal }),
            taken(what, (now) => [
              ...(now.value === value ? [] : [`it holds ${JSON.stringify(now.value)}`]),
              ...(now.revision === (value === before ? revision : revision + 1)
                ? []
                : [`revision ${revision} became ${now.revision}`]),
              ...(value === before || engine.values.get(runtime_id)?.includes(value)
                ? []
                : ["the engine never got it"]),
            ]),
          );
        }
        break;
      }
      case "look":
        if (b % 4 === 1 && ![...state.outputs.values()].some(isLong)) {
          this.#act({ _tag: "Act", client, action: "show", a: 0, b });
          break;
        }
        this.#inspect(person, page, a, engine, b % 2 === 0);
        break;
      case "emit": {
        const data = { n: (this.#token += 1) };
        const text = JSON.stringify(data);
        /** How often the page had shown the event when the person last sent it. */
        let landed = 0;
        this.#ask(
          person,
          say(`emit ${data.n}`),
          (signal) => {
            landed =
              page.followed?.events.filter((entry) => entry === text).length ?? 0;
            this.#emits.set(text, (this.#emits.get(text) ?? 0) + 1);
            return notebook.emit({ type: "simulated.note", data }, { signal });
          },
          (outcome) => {
            if (outcome.ok && (history.emitted.get(text) ?? 0) <= landed) {
              this.#breaks(
                `${person.name} was told of event ${data.n}, which was published ${landed} times before and not again`,
              );
            }
          },
        );
        break;
      }
      case "rename": {
        const path = `m${b % 3}${extension}`;
        const what = say(`rename to ${path}`);
        this.#ask(
          person,
          what,
          (signal) => notebook.update({ path }, { signal }),
          taken(what, (record) =>
            record.path === path && history.paths.has(path)
              ? []
              : [`it is at ${record.path}`],
          ),
        );
        break;
      }
      case "deleteNotebook": {
        // Two entries of one path look like a mistake, so the older one goes first.
        const listed = [...person.catalog.state.notebooks.values()];
        const twin = listed.find(({ id, path }) =>
          listed.some((other) => other.id !== id && other.path === path),
        );
        const target = this.histories.get(twin?.id ?? page.id) ?? history;
        const what = say(`delete ${target.id} at ${target.path}`);
        /** The other documents at the path when the person asked, if a file was there. */
        let beside: ReadonlyArray<History.History> = [];
        this.#ask(
          person,
          what,
          (signal) => {
            // A deletion can wait on the disk for as long as it likes.
            this.#ends.set(target.id, Infinity);
            beside = this.#files.has(target.path ?? "")
              ? [...this.histories.values()].filter(
                  ({ id, life, removed, path }) =>
                    id !== target.id &&
                    life === target.life &&
                    !removed &&
                    path === target.path,
                )
              : [];
            return person.client.notebook(target.id).delete({ signal });
          },
          taken(what, () => {
            const other = beside.find(({ id }) => !this.#orphans.has(id));
            // One of them that moved or went meanwhile took the file along.
            const stayed = beside.every(
              ({ life, removed, path }) =>
                life === this.#life?.number && !removed && path === target.path,
            );

            return [
              ...this.#remains(target),
              ...(other !== undefined &&
              stayed &&
              this.#fileless.has(target.id) &&
              !this.#files.has(target.path ?? "")
                ? [`it had no file, and the one of ${other.id} is gone`]
                : []),
            ];
          }),
        );
        break;
      }
    }
  }

  /** Creates a document, and checks that it is a new one with a file. */
  #create(person: Person, path: string): void {
    const what = `create ${path}`;
    let listed: ReadonlySet<string> = new Set();
    this.#ask(
      person,
      what,
      (signal) => {
        listed = new Set(person.catalog.state.notebooks.keys());
        this.#creations.add(path);

        return person.client.createNotebook({ project_id: "p1", path }, { signal });
      },
      (outcome) => {
        if (!outcome.ok) {
          return;
        }
        const created = this.histories.get(outcome.data.id);

        if (listed.has(outcome.data.id)) {
          this.#wrong(person, what, ["it is one that was listed before"]);
        }

        // A host that stops may no longer list it, and the next one finds the file.
        if (created?.life === this.#life?.number && !created?.paths.has(path)) {
          this.#wrong(person, what, ["no such document is listed"]);
        }
        // Someone may have moved or deleted it before the answer got through.
        const now = created?.path ?? path;
        if (
          created?.removed !== true &&
          !this.#files.has(now) &&
          !this.#emptied.has(now)
        ) {
          this.#wrong(person, what, [`there is no file at ${now}`]);
        }
      },
    );
  }

  /** Runs cells, and checks that a run of their own is what the person is told of. */
  #run(person: Person, page: Page, ids: ReadonlyArray<string>): void {
    if (ids.length === 0) {
      return;
    }
    const { client } = page.session;
    const what = `run ${ids.join(",")} in ${page.session.state.notebook?.path}`;
    let before = new Set<string>();

    this.#ask(
      person,
      what,
      (signal) => {
        this.#runs += 1;
        before = new Set(page.session.state.runs.keys());

        return client.run({ cells: ids.map((id) => ({ id })), signal });
      },
      (outcome) => {
        if (!outcome.ok) {
          return;
        }
        const { id, origin } = outcome.data;

        this.#wrong(person, what, [
          ...(origin.kind === "cells" && origin.cell_ids.join() === ids.join()
            ? []
            : [`it runs ${JSON.stringify(origin)}`]),
          ...(before.has(id) ? [`it is run ${id}, which the page showed before`] : []),
        ]);
      },
    );
  }

  /** What is left of a document whose deletion the host confirmed. */
  #remains(history: History.History): Array<string> {
    const { path, saved, life } = history;
    const text = path === null ? undefined : this.#files.get(path);
    // Another document may have taken the path since, or be about to.
    const taken =
      this.#wire.exchanges.some((exchange) => exchange.path === "/notebooks") ||
      [...this.histories.values()].some(
        (other) => other !== history && !other.removed && other.path === path,
      );

    return [
      ...(history.removed || this.#life?.number !== life ? [] : ["it is still listed"]),
      ...(taken || text === undefined || etagOf(text) !== saved
        ? []
        : [`its file is still at ${path}`]),
    ];
  }

  /**
   * Reads the whole of something a page shows a part of: a long output, a table, or the
   * value of a variable. What it gets belongs to what the page showed, or it gets nothing.
   * With `again`, the person runs the cell again while they still read.
   */
  #inspect(
    person: Person,
    page: Page,
    pick: number,
    engine: Engine.Ledger,
    again: boolean,
  ): void {
    const { client, state } = page.session;
    const looks = [
      ...[...state.outputs.values()].flatMap((output) => {
        const { preview, relation } = Session.shown(output);

        return [
          ...(preview === undefined
            ? []
            : [
                {
                  what: `text ${output.id}`,
                  from: output.execution_id,
                  read: client.readOutput(preview.id, preview.revision),
                  expected: (text: string) =>
                    text === engine.executions.get(output.execution_id)?.output ||
                    // The cell displayed something else since the page showed this.
                    !text.startsWith(
                      engine.executions.get(output.execution_id)?.output?.slice(0, 9) ??
                        "",
                    ),
                },
              ]),
          ...(relation === undefined
            ? []
            : [
                {
                  what: `table ${relation.revision}`,
                  from: output.execution_id,
                  read: Effect.map(
                    client.queryRelation(relation.execution_id, relation.revision, {
                      kind: "page",
                      offset: 0,
                      limit: 10,
                    }),
                    (result) =>
                      JSON.stringify(result.kind === "page" ? result.rows : null),
                  ),
                  expected: (text: string) =>
                    text === JSON.stringify([[engine.tables.get(relation.revision)]]),
                },
              ]),
        ];
      }),
      ...[...state.variables.values()].map(({ name, revision }) => ({
        what: `value ${name} of ${revision.execution_id}`,
        from: revision.execution_id,
        read: Effect.flatMap(client.readValue(name, revision), (response) =>
          response.ok
            ? Effect.promise(() => response.text())
            : Effect.fail(`refused with ${response.status}`),
        ),
        expected: (text: string) =>
          text ===
          JSON.stringify(
            engine.executions.get(revision.execution_id)?.variables.get(name),
          ),
      })),
    ];
    // Outputs are few beside values, and a table may give way to another one soon.
    const [first] = looks;
    const look = pick % 3 === 0 ? first : at(looks, pick);

    if (look === undefined) {
      const cell = [...state.cells.values()].find(({ code }) =>
        /^let |show (?:big|table)/.test(code ?? ""),
      );
      this.#run(person, page, cell === undefined ? [] : [cell.id]);
      return;
    }
    const { what, from, read, expected } = look;
    this.#say(`${person.name} reads ${what}`);
    this.#waiting += 1;
    void Effect.runPromiseExit<string, unknown>(read).then((exit) => {
      this.#waiting -= 1;
      this.#say(`${person.name} gets ${what}: ${exit._tag}`);
      if (Exit.isSuccess(exit) && !expected(exit.value)) {
        this.#wrong(person, what, [`it is ${exit.value.slice(0, 80)}`]);
      }
    });
    const cell = state.executions.get(from)?.cell_id ?? null;

    if (again && cell !== null && state.cells.has(cell)) {
      this.#run(person, page, [cell]);
    }
  }

  // ---- steps ------------------------------------------------------------

  async #fault(fault: Fault, pick: number): Promise<void> {
    const { exchanges } = this.#wire;
    const among = (...phases: ReadonlyArray<Wire.Exchange["phase"]>) =>
      at(
        exchanges.filter((exchange) => phases.includes(exchange.phase)),
        pick,
      );
    const hit = (
      exchange: Wire.Exchange | undefined,
      act: (found: Wire.Exchange) => void,
    ) => {
      if (exchange !== undefined) {
        this.#say(`${fault}: ${exchange.label}`);
        act(exchange);
      }
    };

    switch (fault) {
      case "lose":
        hit(among("sent"), (exchange) => exchange.lose());
        break;
      case "loseReply":
        hit(among("answered", "handled"), (exchange) => exchange.lose(pick % 2 === 0));
        break;
      case "deaf": {
        // Longer than a client keeps trying, so it gives up without an outcome.
        const person = at(this.#people, pick);

        if (person !== undefined) {
          this.#say(`${person.name} hears no answers for a while`);
          this.#wire.deafen(person.name, 62_000);
        }
        break;
      }
      case "giveUp": {
        const waiting = this.#people.flatMap(({ name, asking }) =>
          [...asking].map((patience) => ({ name, patience })),
        );
        const tired = at(waiting, pick);

        if (tired !== undefined) {
          if (pick % 2 === 0) {
            this.#say(`${tired.name} gives up waiting`);
            tired.patience.abort();
          } else {
            this.#wire.tire(tired.name, () => {
              this.#say(`${tired.name} gives up as the answer arrives`);
              tired.patience.abort();
            });
          }
        }
        break;
      }
      case "cut":
        hit(among("streaming"), (exchange) => exchange.lose());
        break;
      case "cutWithin":
        hit(among("streaming"), (exchange) => exchange.lose(true));
        break;
      case "end":
        hit(among("streaming"), (exchange) => exchange.finish());
        break;
      case "stall":
        hit(among("streaming"), (exchange) => {
          exchange.stalled = true;
        });
        break;
      case "twice":
        hit(
          at(
            exchanges.filter(({ phase, stream }) => phase !== "sent" && !stream),
            pick,
          ),
          (exchange) => exchange.arrive(),
        );
        break;
      case "gateway":
        hit(among("sent"), (exchange) =>
          exchange.refuse(at([502, 503, 504], pick) ?? 502),
        );
        break;
      case "diskFull":
        this.#say("the disk is full for the next write");
        this.#disk.full = true;
        break;
      case "crashEngine":
      case "resetEngine": {
        const engine = at([...(this.#life?.engines ?? [])], pick);

        if (engine !== undefined) {
          const [id, instance] = engine;
          this.#say(`${fault}: ${this.histories.get(id)?.path}`);
          void Effect.runPromise(
            fault === "crashEngine"
              ? instance.crash("crashed")
              : instance.reset("reset"),
          );
        }
        break;
      }
      case "stopHost":
        this.#stop(pick % 2 === 0);
        break;
      case "killHost":
        await this.#kill();
        break;
    }
    await this.#settle();
  }

  /**
   * Has a person save and lets the host make some of the file calls that takes, so another
   * program acts within the save. Answers the file it writes, if a page shows one.
   */
  async #within({ how, pick, after }: Extract<Step, { _tag: "Outside" }>) {
    const person = at(this.#people, pick);
    const path = person?.page?.session.state.notebook?.path ?? undefined;

    if (person === undefined || path === undefined || how === "guide" || after === 0) {
      return undefined;
    }
    this.#act({ _tag: "Act", client: pick, action: "save", a: 0, b: 0 });
    await this.#settle();
    const sent = this.#wire.exchanges.findLast(
      ({ client, stream, phase }) =>
        client === person.name && !stream && phase === "sent",
    );
    await this.#deliver(sent?.next() ?? undefined);

    for (let left = after; left > 0 && this.#disk.calls.length > 0; left -= 1) {
      const [call] = this.#disk.calls;
      await this.#deliver(
        call && { label: `disk: ${call.label}`, deliver: call.release },
      );
    }
    return path;
  }

  #outside(
    how: "write" | "replace" | "delete" | "guide",
    pick: number,
    within: string | undefined,
  ): void {
    if (how === "guide") {
      const n = (this.#token += 1);
      this.#say(`another program writes AGENTS.md ${n}`);
      NodeFs.writeFileSync(this.#at("AGENTS.md"), `Guide ${n}`);
      return;
    }
    const path =
      within !== undefined && this.#files.has(within)
        ? within
        : at([...this.#files.keys()].toSorted(), pick);

    if (path === undefined) {
      return;
    }
    if (how === "delete") {
      this.#say(`another program deletes ${path}`);
      NodeFs.rmSync(this.#at(path));
      this.#replaced.add(this.#files.get(path) ?? "");
      this.#emptied.add(path);
      for (const { id, life, removed, path: held } of this.histories.values()) {
        if (life === this.#life?.number && !removed && held === path) {
          this.#orphans.add(id);

          if (![...this.#saving].some((saving) => saving.id === id)) {
            this.#fileless.add(id);
          }
        }
      }
      this.#files.delete(path);
      return;
    }
    // No one else writes this text, so a file that holds it holds this version.
    const code = this.#code(pick % 8);
    this.#say(`another program ${how}s ${path}: ${JSON.stringify(code)}`);
    this.#replaced.add(this.#files.get(path) ?? "");
    this.#write(path, cells(code, "let w = 1"), "outside", how === "replace");
  }

  /** Starts a host again once the last one has ended. */
  #restart(): void {
    if (this.#life === null && this.#ending === null) {
      this.#start();
    }
  }

  async step(step: Step): Promise<void> {
    switch (step._tag) {
      case "Flow":
        await this.#flow(step.count);
        break;
      case "Deliver":
        await this.#deliver(at(this.#deliveries(), step.pick));
        break;
      case "Wait":
        this.#say(`${step.ms} ms pass`);
        await this.#pass(step.ms);
        break;
      case "Act":
        this.#act(step);
        await this.#settle();
        if (step.action === "look" && step.b % 2 === 0) {
          // The read and the run that outdates it reach the host together.
          const name = at(this.#people, step.client)?.name;
          const [read, run] = this.#wire.exchanges
            .filter(
              ({ client, stream, phase }) =>
                client === name && !stream && phase === "sent",
            )
            .slice(-2);
          await this.#deliver(read?.next() ?? undefined);
          await this.#deliver(run?.next() ?? undefined);
        }
        break;
      case "Fault":
        await this.#fault(step.fault, step.pick);
        break;
      case "Outside":
        this.#outside(step.how, step.pick, await this.#within(step));
        if (step.how === "delete" && step.pick % 2 === 0) {
          await this.#settle();
          const [person] = this.#people;
          const [path] = [...this.#emptied].toReversed();

          // Who misses the file makes the document again, beside the entry that lost it.
          if (person !== undefined && path !== undefined && !this.#files.has(path)) {
            this.#create(person, path);

            // They may clean up the old entry then, which has to leave the new file alone.
            if (step.pick % 4 === 0) {
              await this.#settle();
              await this.#flow(80);
              this.#act({
                _tag: "Act",
                client: 0,
                action: "deleteNotebook",
                a: 0,
                b: 0,
              });
            }
          }
        }
        await this.#settle();
        break;
    }
    if (step._tag === "Wait") {
      this.#restart();
      await this.#settle();
    }
  }

  /** Delivers what waits, the oldest first, at most `count` times. */
  async #flow(count: number): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      const [next] = this.#deliveries();

      if (next === undefined) {
        return;
      }
      await this.#deliver(next);
    }
  }

  // ---- the end ----------------------------------------------------------

  /** Whether nothing is left to happen but the passing of time. */
  #unsettled(): Array<string> {
    const live = [...this.histories.values()].filter(
      ({ life, removed }) => life === this.#life?.number && !removed,
    );

    return [
      ...(this.#life?.host === null ? ["the host starts"] : []),
      ...this.#wire.exchanges.flatMap(({ stalled, label }) =>
        stalled ? [`${label} is silent`] : [],
      ),
      ...(this.#waiting > 0 ? [`${this.#waiting} requests have no outcome`] : []),
      ...this.#people.flatMap(({ name, catalog, page }) => [
        ...(catalog.state.phase === "live" ? [] : [`${name} waits for the catalog`]),
        ...(page === null ||
        page.session.state.status === "closed" ||
        (page.session.state.phase === "live" &&
          page.session.state.status === "connected")
          ? []
          : [`${name} waits for its notebook`]),
        ...(page === null ||
        page.session.state.phase !== "live" ||
        page.session.state.analysis?.document_etag === page.session.state.document?.etag
          ? []
          : [`${name} waits for the analysis`]),
      ]),
      ...live.flatMap((history) => [
        ...[...history.runs].flatMap(([id, { status }]) =>
          status === "completed" ? [] : [`run ${id} is ${status}`],
        ),
        ...(history.runtime === "starting" || history.runtime === "stopping"
          ? [`the runtime of ${history.path} is ${history.runtime}`]
          : []),
      ]),
    ];
  }

  /** Lets everything come to rest without faults, within `limit` virtual milliseconds. */
  async #rest(limit: number): Promise<void> {
    const deadline = this.#clock.currentTimeMillisUnsafe() + limit;

    for (;;) {
      this.#restart();
      await this.#settle();
      await this.#flow(100_000);
      this.#answer();
      await this.#flow(100_000);
      const left = this.#unsettled();

      if (left.length === 0 && this.#life !== null && this.#deliveries().length === 0) {
        return;
      }
      const now = this.#clock.currentTimeMillisUnsafe();

      if (now >= deadline) {
        this.#breaks(...left.map((line) => `after ${limit} quiet ms, ${line}`));
        this.#breaks("the world never comes to rest");
        this.#report();
      }
      const next = this.#clock.stateUnsafe().sleeps[0]?.[0] ?? now + 1000;
      await this.#pass(Math.max(1, Math.min(next, deadline) - now));
    }
  }

  /** Answers the inputs cells wait for, whether or not a page shows them. */
  #answer(): void {
    const [person] = this.#people;

    for (const { id, life, removed, pending } of this.histories.values()) {
      if (life !== this.#life?.number || removed || person === undefined) {
        continue;
      }
      for (const input of pending) {
        this.#waiting += 1;
        void person.client
          .notebook(id)
          .input(input, { value: "done" })
          .finally(() => {
            this.#waiting -= 1;
          });
      }
    }
  }

  /** The records a new stream of the host opens with, by kind and id. */
  async #truth(notebookId?: string): Promise<ReadonlyMap<string, string>> {
    const host = this.#life?.host;
    const entries: Array<Records.Entry> = [];
    let done = false;

    if (host !== null && host !== undefined) {
      void Effect.runPromise(
        host.events({ notebookId }).pipe(
          Effect.flatMap(
            Stream.runForEachWhile((entry) =>
              Effect.sync(() => {
                entries.push(entry);
                return entry.event !== "ready";
              }),
            ),
          ),
          Effect.provideService(Clock.Clock, this.#clock),
          Effect.ensuring(
            Effect.sync(() => {
              done = true;
            }),
          ),
        ),
      );
    }
    await this.#settle();
    if (!done) {
      this.#breaks("a new stream never becomes ready");
    }

    return new Map(
      entries.flatMap((entry) => {
        if (entry.event === "ready" || entry.event === "attachment") {
          return [];
        }
        const record = History.recordIn<{ id?: string }>(entry);

        return [
          [`${entry.event} ${record.id ?? ""}`, History.canonical(record)] as const,
        ];
      }),
    );
  }

  #compare(
    who: string,
    shown: ReadonlyMap<string, string>,
    truth: ReadonlyMap<string, string>,
  ) {
    for (const [name, record] of truth) {
      const found = shown.get(name);

      if (found !== record) {
        this.#breaks(`${who} shows ${name} as ${found}, and the host holds ${record}`);
      }
    }
    for (const name of shown.keys()) {
      if (!truth.has(name)) {
        this.#breaks(`${who} shows ${name}, which the host does not hold`);
      }
    }
  }

  /** What the list of documents gets wrong about the documents there are. */
  #listing(): Array<string> {
    const listed = [...this.histories.values()].filter(
      ({ life, removed }) => life === this.#life?.number && !removed,
    );
    const open = this.#people.flatMap(({ page }) =>
      page === null || page.session.state.status === "closed" ? [] : [page.id],
    );
    return this.#people.flatMap(({ catalog: { state } }) => [
      ...same(
        "documents",
        state.notebooks.keys(),
        listed.map(({ id }) => id),
      ),
      ...same(
        "runtimes",
        state.runtimes.keys(),
        listed.flatMap(({ runtimeId }) => runtimeId ?? []),
      ),
      ...same(
        "readers of",
        [...state.attachments.values()].map((entry) => entry.notebook_id),
        open,
      ),
    ]);
  }

  /** Checks that every client shows what the host holds. */
  async #agree(): Promise<void> {
    const catalog = await this.#truth();

    for (const { name, catalog: session } of this.#people) {
      const { state } = session;
      this.#compare(
        `${name}'s catalog`,
        shownRecords({
          host: state.host === null ? [] : [state.host],
          "mori.guide": state.guides.values(),
          project: state.projects.values(),
          notebook: state.notebooks.values(),
          runtime: state.runtimes.values(),
        }),
        catalog,
      );
    }
    this.#breaks(...this.#listing());
    for (const { name, page } of this.#people) {
      if (page === null || page.session.state.status === "closed") {
        continue;
      }
      const { state } = page.session;
      const shown = shownRecords({
        notebook: single(state.notebook),
        document: single(state.document),
        analysis: single(state.analysis),
        "mori.syntax": single(state.syntax),
        runtime: single(state.runtime),
        cell: state.cells.values(),
        run: state.runs.values(),
        execution: state.executions.values(),
        output: state.outputs.values(),
        console: state.consoles.values(),
        variable: state.variables.values(),
        input: state.inputs.values(),
        "mori.binding": state.bindings.values(),
      });
      this.#compare(name, shown, await this.#truth(page.id));

      const history = this.histories.get(page.id);
      const engine = this.#ledgers.get(page.id);

      if (history === undefined || engine === undefined) {
        continue;
      }
      const events = history.announced
        .filter(({ position }) => position > (page.followed?.from ?? 0))
        .map(({ text }) => text);

      this.#breaks(
        ...Promises.ran(state, history, engine).map((line) => `${name}: ${line}`),
        ...(page.followed === null || page.followed.events.join() === events.join()
          ? []
          : [
              `${name} followed the events ${events.join()} and saw ${page.followed.events.join()}`,
            ]),
        ...(state.attachments.size ===
        this.#people.filter(
          (other) =>
            other.page?.id === page.id && other.page.session.state.status !== "closed",
        ).length
          ? []
          : [`${name} sees ${state.attachments.size} attached`]),
        ...(state.runtime?.state.status === "ready" &&
        this.#halted.has(state.runtime.id)
          ? [`${name} shows runtime ${state.runtime.id} ready after it was stopped`]
          : []),
      );
    }
    this.#report();
  }

  /** Checks what the files hold against what the host says is saved. */
  #saved(): void {
    const listed = [...this.histories.values()].filter(
      ({ life, removed }) => life === this.#life?.number && !removed,
    );

    for (const [path, text] of this.#files) {
      // Two documents name one path when another program deleted the file of the first.
      const here = listed.filter((history) => history.path === path);
      const last = this.#contents.findLast((content) => content.path === path);

      if (
        last?.by === "host" &&
        here.length > 0 &&
        here.every(({ saved }) => saved !== etagOf(text))
      ) {
        this.#breaks(
          `${path} holds ${this.#versionOf(etagOf(text))}, and the host says another revision is saved`,
        );
      }
    }
    for (const { id, path, saved } of listed) {
      if (
        path !== null &&
        saved !== null &&
        !this.#files.has(path) &&
        !this.#orphans.has(id)
      ) {
        this.#breaks(`${path} is listed as saved and has no file`);
      }
    }
    // What another program wrote stays somewhere until someone lets it go: at its path, in
    // a conflict copy, in the private file of a killed save, or in the notebook.
    const kept = new Set(
      NodeFs.readdirSync(this.#disk.root).map((name) =>
        NodeFs.readFileSync(this.#at(name), "utf8"),
      ),
    );

    for (const { path, text, etag, by } of this.#contents) {
      if (
        by === "outside" &&
        !kept.has(text) &&
        !this.#replaced.has(text) &&
        !this.#known(etag)
      ) {
        this.#breaks(`what another program wrote to ${path} is lost`);
      }
    }
    // A file never goes back to a revision older than one a client was told is saved.
    for (const { history, version, after } of this.#saves) {
      for (const content of this.#contents.slice(after)) {
        const versions = versionsOf(history, content);
        // New notebooks start alike, so the file may hold another one that has its path,
        // or one that a host made as it stopped and never listed.
        const others =
          (content.text === fresh && this.#creations.has(content.path)) ||
          [...this.histories.values()].some(
            (other) => other !== history && versionsOf(other, content).length > 0,
          );

        if (
          !others &&
          content.by === "host" &&
          versions.length > 0 &&
          versions.every((candidate) => candidate < version)
        ) {
          this.#breaks(
            `${content.path} went back to v${versions.join("/")} after v${version} was reported saved`,
          );
        }
      }
    }
    this.#report();
  }

  /** Lets the world come to rest, checks it, and ends it. */
  async end(): Promise<void> {
    this.#say("the faults stop");
    this.#disk.full = false;
    this.#wire.heal();
    await this.#rest(180_000);

    // A page whose notebook left, as after the host restarted, opens another.
    for (const person of this.#people) {
      if (person.page === null || person.page.session.state.status === "closed") {
        this.#open(person, 0);
      }
    }
    await this.#rest(60_000);
    await this.#agree();
    this.#saved();

    // Results that only their retention keeps are gone by then, for everyone.
    this.#say("a while later");
    await this.#pass(61_000);
    await this.#rest(60_000);
    await this.#agree();

    for (const { name, page } of this.#people) {
      if (page === null || page.session.state.status === "closed") {
        continue;
      }
      for (const execution of page.session.state.executions.values()) {
        if (execution.cell_id === null) {
          this.#breaks(`${name} still shows scratch code that ended over a minute ago`);
        }
      }
    }
    for (const { engine, index } of this.#dropped) {
      const runtime = engine.preparations[index];

      if (typeof runtime === "string") {
        this.#breaks(`runtime ${runtime} started after a stop dropped its preparation`);
      }
    }
    const histories = [...this.histories.values()];
    const made = histories.reduce((sum, { runs }) => sum + runs.size, 0);

    if (made > this.#runs) {
      this.#breaks(`people asked for ${this.#runs} runs, and the host made ${made}`);
    }
    for (const [text, times] of histories.flatMap(({ emitted }) => [...emitted])) {
      if (times > (this.#emits.get(text) ?? 0)) {
        this.#breaks(`the event ${text} was published more often than people asked`);
      }
    }
    for (const person of this.#people) {
      if (person.page !== null && person.page.session.state.status !== "closed") {
        this.#save(person, person.page, 0);
        await this.#rest(60_000);
        const { document, notebook } = person.page.session.state;

        if (document === null || document.saved_etag !== document.etag) {
          this.#breaks(`${person.name} cannot save ${notebook?.path}`);
        }
      }
    }
    this.#saved();
    await this.#leave();
  }

  /** Closes everything and checks that nothing is left. */
  async #leave(): Promise<void> {
    for (const person of this.#people) {
      this.#close(person);
      person.catalog.close();
    }
    await this.#settle();
    await this.#flow(100_000);
    this.#stop(true);
    await this.#settle();

    for (let waited = 0; this.#ending !== null && waited < 60; waited += 1) {
      await this.#flow(100_000);
      await this.#pass(1000);
    }
    const private_ = NodeFs.readdirSync(this.#disk.root).filter((name) =>
      name.endsWith(".tmp"),
    );
    const failed = this.#observed.lines.filter(
      ({ event }) =>
        event === "mori.stream.follower_failed" ||
        event === "mori.store.delete_abandoned",
    );
    this.#breaks(
      ...(this.#ending === null ? [] : ["the host never stops"]),
      ...(this.#disk.open === 0 ? [] : [`${this.#disk.open} files stay open`]),
      ...this.#disk.calls.map((call) => `a call waits forever: ${call.label}`),
      ...this.#wire.exchanges.map(
        (exchange) => `a request is still open: ${exchange.label}`,
      ),
      ...this.#clock
        .stateUnsafe()
        .sleeps.map(([time]) => `something still sleeps until ${time}`),
      ...(this.#fibers.size === 0 ? [] : [`${this.#fibers.size} fibers are left`]),
      ...(private_.length > this.#excused
        ? [`files are left: ${private_.join(", ")}`]
        : []),
      ...failed.map((line) => `the host logged ${line.event}: ${line.cause}`),
    );
    this.#report();
  }

  /** Lets go of everything, whatever state the world is in. */
  async abandon(): Promise<void> {
    for (const person of this.#people) {
      person.page?.session.close();
      person.catalog.close();
    }
    this.#disk.die();
    this.#wire.drop();
    await Promise.race([
      this.#life?.app.dispose() ?? this.#ending ?? Promise.resolve(),
      new Promise((resolve) => {
        setTimeout(resolve, 200);
      }),
    ]);
    Disk.mount(null);
  }

  get trace(): string {
    return this.#trace.join("\n");
  }
}

/** What a list shows wrongly of what there is. */
const same = (what: string, a: Iterable<string>, b: Iterable<string>) => {
  const [shown, real] = [[...a].toSorted().join(), [...b].toSorted().join()];

  return shown === real ? [] : [`the list shows ${what} ${shown}, not ${real}`];
};

/** The versions of a notebook that a content of one of its files can be. */
const versionsOf = ({ paths, revisions }: History.History, { path, etag }: Content) =>
  paths.has(path)
    ? revisions.flatMap((revision) =>
        revision.etag === etag ? [revision.version] : [],
      )
    : [];

const etagOf = (text: string): string => {
  const { cells: content, appConfig } = format.decode(text);

  return Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n"),
    cells: content,
    appConfig,
  }).etag;
};

/** The options of the decision a refused save asks for, or null. */
const decisionIn = (problem: Problem): ReadonlyArray<string> | null =>
  "_tag" in problem && problem._tag === "DecisionRequiredProblem"
    ? (problem.decisions[0]?.options.map(({ id }) => id) ?? null)
    : null;

/** Whether a page shows only a part of an output: a table, or a text cut short. */
const isLong = (output: Parameters<typeof Session.shown>[0]) => {
  const { relation, preview } = Session.shown(output);

  return relation !== undefined || preview !== undefined;
};

const single = <A>(record: A | null): ReadonlyArray<A> =>
  record === null ? [] : [record];

/** Records by kind and id, as {@link canonical} text. */
const shownRecords = (kinds: Readonly<Record<string, Iterable<object>>>) =>
  new Map(
    Object.entries(kinds).flatMap(([kind, records]) =>
      [...records].map(
        (record) =>
          [
            `${kind} ${"id" in record ? String(record.id) : ""}`,
            History.canonical(record),
          ] as const,
      ),
    ),
  );
