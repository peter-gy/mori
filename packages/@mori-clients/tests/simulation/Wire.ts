/**
 * The network of a simulation, between clients that call `fetch` and a host's web handler.
 *
 * A request, its answer, and each event of a stream wait on the wire until the simulation
 * delivers them, one at a time, or loses them. A client that gives up on a request leaves
 * it on the wire, since a request that was sent can still arrive.
 *
 * @module
 */
import type * as Http from "@mori/core/Http";
import { Predicate } from "effect";

/** Where requests go, or null while nothing listens. */
export type Handler = Http.WebHandler["handler"];

/** Something on the wire that can happen next. */
export interface Delivery {
  readonly label: string;
  readonly deliver: () => void;
}

type Phase =
  /** On its way to the host. */
  | "sent"
  /** With the host. */
  | "handled"
  /** Its answer, or the head of its stream, is on its way back. */
  | "answered"
  /** Its events are on their way back. */
  | "streaming"
  | "over";

/** How long a request can take to reach the host, in milliseconds. After that it is lost. */
const transit = 25_000;

/** How many events of a stream are on the wire before the host has to wait. */
const window = 4;

const connection: Http.Connection = { remoteAddress: "127.0.0.1", localPort: 2718 };

const reset = () => new TypeError("The connection was reset");

/** One request with its answer. */
export class Exchange {
  readonly #wire: Wire;
  readonly client: string;
  readonly method: string;
  readonly path: string;
  readonly key: string | null;
  readonly body: string;
  readonly stream: boolean;
  readonly #request: () => Request;
  readonly #resolve: (response: Response) => void;
  readonly #reject: (error: unknown) => void;
  /** Ends the host's work on the request, as its closed connection does. */
  readonly #hangUp = new AbortController();
  readonly #since: number;
  phase: Phase = "sent";
  /** Whether the client gave up on the request, so nobody waits for its answer. */
  abandoned = false;
  /** Whether nothing of the stream arrives any more, though both ends think it is open. */
  stalled = false;
  #answer: Response | null = null;
  #bytes: ArrayBuffer | null = null;
  #events: Array<string | null> = [];
  #reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  #reading = false;
  #out: ReadableStreamDefaultController<Uint8Array> | null = null;

  constructor(
    wire: Wire,
    client: string,
    url: string,
    init: RequestInit,
    settle: {
      readonly resolve: (response: Response) => void;
      readonly reject: (error: unknown) => void;
    },
  ) {
    const headers = new Headers(init.headers);
    headers.set("host", "127.0.0.1:2718");
    const { pathname, search } = new URL(url);
    const { body } = init;

    this.#wire = wire;
    this.#since = wire.now();
    this.client = client;
    this.method = init.method ?? "GET";
    this.path = pathname.replace(/^\/api\/marimo\/v1/, "") + search;
    this.key = headers.get("idempotency-key");
    this.body = Predicate.isUint8Array(body)
      ? new TextDecoder().decode(body)
      : String(body ?? "");
    this.stream = headers.get("accept") === "text/event-stream";
    this.#request = () =>
      new Request(url, {
        method: this.method,
        headers,
        signal: this.#hangUp.signal,
        body: this.method === "GET" ? null : (body ?? null),
      });
    this.#resolve = settle.resolve;
    this.#reject = settle.reject;
    init.signal?.addEventListener("abort", () => this.#abandon(init.signal?.reason), {
      once: true,
    });
  }

  get label(): string {
    return `${this.client} ${this.method} ${this.path}${this.key === null ? "" : ` [${this.key}]`}`;
  }

  /** Whether the request has been on its way for longer than any request takes. */
  get late(): boolean {
    return this.phase === "sent" && this.#wire.now() - this.#since > transit;
  }

  /** What the wire can do next with this exchange, if anything. */
  next(): Delivery | null {
    switch (this.phase) {
      case "sent":
        return { label: `arrives: ${this.label}`, deliver: () => this.arrive() };
      case "answered":
        return this.abandoned
          ? null
          : { label: `answers: ${this.label}`, deliver: () => this.#receive() };
      case "streaming":
        return this.#events.length === 0 || this.stalled
          ? null
          : {
              label: `event: ${this.client} ${named(this.#events[0])}`,
              deliver: () => this.#take(),
            };
      default:
        return null;
    }
  }

  /** Hands the request to the host, which may already have it when a proxy sends it twice. */
  arrive(): void {
    const { handler } = this.#wire;

    if (handler === null) {
      this.lose();
      return;
    }
    const again = this.phase !== "sent";

    if (!again) {
      this.phase = "handled";
    }
    void handler(this.#request(), connection).then(
      async (response) => {
        if (again || this.phase === "over" || this.abandoned) {
          await response.body?.cancel();
          if (!again) {
            this.phase = "over";
            this.#close();
          }
          return;
        }
        if (!this.stream || response.status !== 200) {
          this.#bytes = await response.arrayBuffer();
        }
        this.#answer = response;
        this.phase = this.phase === "handled" ? "answered" : this.phase;
      },
      (error: unknown) => {
        // A host that ends while it starts refuses what it was sent.
        if (this.#wire.handler === handler) {
          this.#wire.failed(error);
        }
        if (!again) {
          this.lose();
        }
      },
    );
  }

  /** Breaks the connection. The client learns it now, and the host if it has the request. */
  lose(partial = false): void {
    if (this.phase === "over") {
      return;
    }
    const { phase } = this;
    this.phase = "over";

    if (phase === "streaming") {
      const event = this.#events[0];

      if (partial && typeof event === "string") {
        this.#send(event.slice(0, Math.ceil(event.length / 2)));
      }
      this.#out?.error(reset());
    } else if (partial && phase === "answered" && this.#bytes?.byteLength) {
      const bytes = new Uint8Array(this.#bytes);
      this.#resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(bytes.slice(0, Math.floor(bytes.length / 2)));
              controller.error(reset());
            },
          }),
          this.#answer ?? {},
        ),
      );
    } else {
      this.#reject(reset());
    }
    this.#close();
  }

  /** Closes a stream in order, as a proxy does that ends long connections. */
  finish(): void {
    if (this.phase === "streaming") {
      this.phase = "over";
      this.#out?.close();
      this.#close();
    }
  }

  /** Answers the way a proxy does whose host is out of reach. */
  refuse(status: number): void {
    if (this.phase !== "sent" || this.abandoned) {
      return;
    }
    this.phase = "over";
    this.#resolve(new Response("{}", { status }));
    this.#close();
  }

  /** Gives the client the answer, and starts to read the events of a stream. */
  #receive(): void {
    const answer = this.#answer;

    if (answer === null) {
      return;
    }
    if (!this.stream && this.#wire.leaves(this.client)) {
      return;
    }
    if (!this.stream && this.#wire.isDeaf(this.client)) {
      this.lose();
      return;
    }
    const head = { status: answer.status, headers: answer.headers };

    if (this.#bytes !== null) {
      this.phase = "over";
      this.#resolve(
        new Response(this.#bytes.byteLength === 0 ? null : this.#bytes, head),
      );
      this.#close();
      return;
    }
    this.phase = "streaming";
    this.#reader = answer.body?.getReader() ?? null;
    this.#resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          start: (controller) => {
            this.#out = controller;
          },
        }),
        head,
      ),
    );
    void this.#read();
  }

  /** Reads events off the host while the wire has room for them. */
  async #read(): Promise<void> {
    if (this.#reading || this.#reader === null) {
      return;
    }
    this.#reading = true;
    const decoder = new TextDecoder();

    while (this.phase === "streaming" && this.#events.length < window) {
      const { done, value } = await this.#reader
        .read()
        .catch(() => ({ done: true, value: undefined }) as const);

      if (done) {
        this.#events.push(null);
        break;
      }
      this.#events.push(...decoder.decode(value).split(/(?<=\n\n)/));
    }
    this.#reading = false;
  }

  /** Gives the client the next event, or the end of the stream. */
  #take(): void {
    const event = this.#events.shift();

    if (typeof event === "string") {
      this.#send(event);
      void this.#read();
    } else {
      this.phase = "over";
      this.#out?.close();
      this.#close();
    }
  }

  #send(text: string): void {
    this.#out?.enqueue(new TextEncoder().encode(text));
  }

  /** The client stopped waiting. A request the host has yet to get may still arrive. */
  #abandon(reason: unknown): void {
    if (this.phase === "over") {
      return;
    }
    this.abandoned = true;
    this.#reject(reason);

    if (this.phase !== "sent" || this.stream) {
      if (this.phase === "streaming") {
        this.#out?.error(reason);
      }
      this.phase = "over";
      this.#close();
    }
  }

  #close(): void {
    this.#hangUp.abort();
    void this.#reader?.cancel().catch(() => {});
    this.#wire.exchanges = this.#wire.exchanges.filter((other) => other !== this);
  }
}

const named = (event: string | null | undefined) =>
  typeof event === "string"
    ? (/^event: (.*)$/m.exec(event)?.[1] ?? event.trim())
    : "(end)";

/** Every open exchange, oldest first. */
export class Wire {
  handler: Handler | null = null;
  exchanges: Array<Exchange> = [];
  /** What each client does that gives up when its next answer arrives. */
  readonly #tired = new Map<string, () => void>();
  /** Until when each client that hears no answers stays so. */
  readonly #deaf = new Map<string, number>();
  /** The key and the body of every request a client sent, oldest first. */
  readonly sent: Array<{ readonly key: string | null; readonly body: string }> = [];
  /** Called when a host that listens cannot answer at all. */
  readonly failed: (error: unknown) => void;
  /** The virtual time in milliseconds. */
  readonly now: () => number;

  constructor(now: () => number, failed: (error: unknown) => void) {
    this.now = now;
    this.failed = failed;
  }

  /** Loses every answer to a client's requests for `ms`, while its streams go on. */
  deafen(client: string, ms: number): void {
    this.#deaf.set(client, this.now() + ms);
  }

  /** Has a client give up at the moment its next answer arrives, so it never hears it. */
  tire(client: string, giveUp: () => void): void {
    this.#tired.set(client, giveUp);
  }

  /** Whether a client gives up instead of hearing an answer. */
  leaves(client: string): boolean {
    const giveUp = this.#tired.get(client);
    this.#tired.delete(client);
    giveUp?.();

    return giveUp !== undefined;
  }

  isDeaf(client: string): boolean {
    return (this.#deaf.get(client) ?? 0) > this.now();
  }

  /** Lets every client hear its answers again. */
  heal(): void {
    this.#deaf.clear();
    this.#tired.clear();
  }

  /** The `fetch` of one client. */
  fetch(client: string): typeof globalThis.fetch {
    return (input, init = {}) =>
      new Promise((resolve, reject) => {
        const exchange = new Exchange(
          this,
          client,
          typeof input === "object" && "url" in input ? input.url : String(input),
          init,
          { resolve, reject },
        );
        this.exchanges.push(exchange);
        this.sent.push({ key: exchange.key, body: exchange.body });
      });
  }

  deliveries(): Array<Delivery> {
    return this.exchanges.flatMap((exchange) => exchange.next() ?? []);
  }

  /** Loses the requests that never arrived in time. */
  expire(): void {
    for (const exchange of this.exchanges) {
      if (exchange.late) {
        exchange.lose();
      }
    }
  }

  /**
   * Stops listening once the host answered what it would. What it sent still arrives, and
   * a request it never answered is lost.
   */
  leave(): void {
    this.handler = null;
    for (const exchange of this.exchanges) {
      if (exchange.phase === "handled") {
        exchange.lose();
      }
    }
  }

  /** Breaks every connection the host has, as when its process ends. */
  drop(): void {
    this.handler = null;
    for (const exchange of this.exchanges) {
      if (exchange.phase !== "sent") {
        exchange.lose();
      }
    }
  }
}
