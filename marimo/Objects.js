/* Copyright 2026 Marimo. All rights reserved. */
import { Host, Notebook, Project } from "./model/Catalog.js";
import { Cell, Document } from "./model/Document.js";
import { Execution, Run } from "./model/Execution.js";
import { Console, Input, Output, Variable } from "./model/Items.js";
import { Attachment, Runtime } from "./model/Runtime.js";
const catalog = ["catalog"];
const notebook = ["notebook"];
const both = ["catalog", "notebook"];
export const objects = [
    { kind: "host", put: Host, streams: catalog },
    { kind: "project", put: Project, streams: catalog, delete: true },
    { kind: "notebook", put: Notebook, streams: both, delete: true },
    { kind: "document", put: Document, streams: notebook },
    { kind: "cell", put: Cell, streams: notebook, delete: true },
    { kind: "runtime", put: Runtime, streams: both, delete: true },
    { kind: "attachment", put: Attachment, streams: both, delete: true },
    { kind: "run", put: Run, streams: notebook, delete: true },
    { kind: "execution", put: Execution, streams: notebook, delete: true },
    { kind: "output", put: Output, streams: notebook },
    { kind: "console", put: Console, streams: notebook, delete: true },
    { kind: "input", put: Input, streams: notebook },
    { kind: "variable", put: Variable, streams: notebook, delete: true },
];
