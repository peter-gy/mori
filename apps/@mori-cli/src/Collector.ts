/** Exports a command's spans and logs to an OpenTelemetry collector. @module */
import { ConfigProvider, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Otlp, OtlpSerialization } from "effect/observability";

/** The exporter of a command of this `version`, as the `OTEL_*` variables set it up. */
export const layer = (version: string) =>
  Otlp.layerFromConfig({
    resource: { serviceName: "mori", serviceVersion: version },
  }).pipe(
    Layer.provide([
      FetchHttpClient.layer,
      OtlpSerialization.layerJson,
      // Effect exports only the signals named here, so naming a collector is enough.
      ConfigProvider.layerAdd(
        ConfigProvider.fromEnvRecord({
          OTEL_TRACES_EXPORTER: "otlp",
          OTEL_LOGS_EXPORTER: "otlp",
        }),
      ),
    ]),
  );
