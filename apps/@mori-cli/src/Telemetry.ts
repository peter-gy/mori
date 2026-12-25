/**
 * Where `mori` commands report what they do: warnings and errors as one line each on
 * standard error, and spans and logs to an OpenTelemetry collector when one is named.
 *
 * Standard output stays what a command promises, such as the protocol of `mori mcp`.
 *
 * @module
 */
import { Config, Effect, Layer, Logger, References, String } from "effect";
import { terminalLabel } from "./Terminal.ts";

/**
 * The least severe level a command logs, from `MORI_LOG_LEVEL`. Defaults to `warn`. A
 * command's `--log-level` takes its place.
 */
const level = Config.Literals(
  ["all", "trace", "debug", "info", "warn", "error", "fatal", "none"],
  "MORI_LOG_LEVEL",
).pipe(Config.withDefault("warn"), Config.map(String.capitalize));

/** Writes each entry as one line of `key=value` pairs, a cause's stack included. */
const lines = Logger.layer([
  Logger.withConsoleError(Logger.map(Logger.formatLogFmt, terminalLabel)),
]);

/**
 * Exports spans and logs when `OTEL_EXPORTER_OTLP_ENDPOINT` names a collector, and
 * nothing otherwise. The other `OTEL_*` variables keep their standard meaning.
 */
const collector = (version: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      // The exporter takes a third of a small command's time to load.
      if (!Object.keys(process.env).some((name) => name.startsWith("OTEL_EXPORTER_"))) {
        return Layer.empty;
      }
      const { layer: exporter } = yield* Effect.promise(() => import("./Collector.ts"));

      return exporter(version);
    }),
  );

/** The loggers, log level, and tracer of a command of this `version`. */
export const layer = (version: string) =>
  collector(version).pipe(
    Layer.provideMerge(lines),
    Layer.provideMerge(Layer.effect(References.MinimumLogLevel, Effect.orDie(level))),
  );
