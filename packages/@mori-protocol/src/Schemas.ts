/** The wire shapes decoded by a mori client.
 * @module
 */
import { Schemas } from "@marimo-team/host-protocol/experimental";
import type { Schema } from "effect";
export { Schemas };
export type AnalysisOutput = typeof Schemas.Analysis.Encoded;
export type AttachmentOutput = typeof Schemas.Attachment.Encoded;
export type CellOutput = typeof Schemas.Cell.Encoded;
export type CellConfig = typeof Schemas.CellConfig.Encoded;
export type CellDiagnosticOutput = typeof Schemas.CellDiagnostic.Encoded;
export type CellInput = typeof Schemas.CellInput.Encoded;
export type Change = typeof Schemas.Change.Encoded;
export type ConsoleOutput = typeof Schemas.Console.Encoded;
export type DocumentOutput = typeof Schemas.Document.Encoded;
export type ExecutionOutput = typeof Schemas.Execution.Encoded;
export type HostOutput = typeof Schemas.Host.Encoded;
export type HostRecordOutput = typeof Schemas.HostRecord.Encoded;
export type InputOutput = typeof Schemas.Input.Encoded;
export type MediaOutput = typeof Schemas.Media.Encoded;
export type NotebookOutput = typeof Schemas.Notebook.Encoded;
export type OutputOutput = typeof Schemas.Output.Encoded;
export type ProjectOutput = typeof Schemas.Project.Encoded;
export type RunOutput = typeof Schemas.Run.Encoded;
export type RuntimeOutput = typeof Schemas.Runtime.Encoded;
export type VariableOutput = typeof Schemas.Variable.Encoded;
export type JsonValueOutput = Schema.Json;
