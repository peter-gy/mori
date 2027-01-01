import { Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
/** Pairs a feature's API with the handlers of all of its groups. */
export const make = (api, options) => ({
    api,
    routes: HttpApiBuilder.layer(api).pipe(Layer.provide(options.handlers)),
    operations: options.operations ?? {},
});
