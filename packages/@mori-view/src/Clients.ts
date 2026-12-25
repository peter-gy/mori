/**
 * Protocol clients of the hosts behind a gateway.
 *
 * {@link of} returns a client that goes through `/api/hosts/<id>/marimo`, where the
 * gateway adds the host's token. Notebook streams announce this tab as a `browser`
 * attachment named `mori-web` with a per-tab identity, so other clients see who is
 * watching.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as Clients from "@mori/view/Clients";
 * import * as Gateway from "@mori/view/Gateway";
 *
 * const program = Effect.gen(function* () {
 *   const gateway = yield* Gateway.Service;
 *   const catalog = Clients.of(gateway, "be8f345b00a0a8ef").events();
 * }).pipe(Effect.provide(Gateway.layerBrowser()));
 * ```
 *
 * @module
 */
import type { Client } from "@mori/clients/Client";
import * as Session from "@mori/clients/Session";
import type * as Gateway from "./Gateway.ts";

const clients = new WeakMap<Gateway.Interface, Map<string, Client>>();

const known = (gateway: Gateway.Interface) => {
  const found = clients.get(gateway) ?? new Map<string, Client>();
  clients.set(gateway, found);
  return found;
};

/**
 * The page's client for one host. Every caller shares it, so a request sent again after
 * an uncertain outcome keeps its key.
 */
export function of(gateway: Gateway.Interface, host: string): Client {
  const client =
    known(gateway).get(host) ??
    Session.connect({
      url: new URL(`/api/hosts/${encodeURIComponent(host)}/marimo`, gateway.origin),
      attachment: gateway.attachment,
      fetch: gateway.fetch,
      clock: gateway.clock,
    });
  assign(gateway, host, client);

  return client;
}

/** Has {@link of} answer `client` for a host, as a renderer that reaches it directly. */
export function assign(gateway: Gateway.Interface, host: string, client: Client) {
  known(gateway).set(host, client);
}
