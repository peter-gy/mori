/** The file a host writes so that clients can find it. */
import { Schema } from "effect";
export declare const Process: Schema.Struct<{
    readonly pid: Schema.Number;
    readonly started_at: Schema.brand<Schema.String, "Timestamp">;
}>;
export declare const HostRecord: Schema.Struct<{
    readonly version: Schema.Literal<1>;
    readonly process: Schema.Struct<{
        readonly pid: Schema.Number;
        readonly started_at: Schema.brand<Schema.String, "Timestamp">;
    }>;
    readonly name: Schema.String;
    readonly url: Schema.String;
    readonly token: Schema.String;
}>;
