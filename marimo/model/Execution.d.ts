/** Runs, their executions, and how each one ended. */
import { Schema } from "effect";
export declare const SucceededOutcome: Schema.Struct<{
    readonly kind: Schema.Literal<"succeeded">;
}>;
export declare const CancelledOutcome: Schema.Struct<{
    readonly kind: Schema.Literal<"cancelled">;
}>;
export declare const RunFailedOutcome: Schema.Struct<{
    readonly kind: Schema.Literal<"failed">;
    readonly message: Schema.NullOr<Schema.String>;
}>;
export declare const RunOutcome: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"succeeded">;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"failed">;
    readonly message: Schema.NullOr<Schema.String>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"cancelled">;
}>]>;
export declare const RunCellsOrigin: Schema.Struct<{
    readonly kind: Schema.Literal<"cells">;
    readonly cell_ids: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
}>;
export declare const RunCodeOrigin: Schema.Struct<{
    readonly kind: Schema.Literal<"code">;
    readonly code: Schema.String;
}>;
export declare const RunRuntimeOrigin: Schema.Struct<{
    readonly kind: Schema.Literal<"runtime">;
}>;
export declare const RunOrigin: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"cells">;
    readonly cell_ids: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"code">;
    readonly code: Schema.String;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"runtime">;
}>]>;
export declare const RunQueued: Schema.Struct<{
    readonly status: Schema.Literal<"queued">;
}>;
export declare const RunRunning: Schema.Struct<{
    readonly status: Schema.Literal<"running">;
    readonly started_at: Schema.brand<Schema.String, "Timestamp">;
}>;
export declare const RunCompleted: Schema.Struct<{
    readonly status: Schema.Literal<"completed">;
    readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
    readonly completed_at: Schema.brand<Schema.String, "Timestamp">;
    readonly outcome: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"succeeded">;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"failed">;
        readonly message: Schema.NullOr<Schema.String>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"cancelled">;
    }>]>;
}>;
export declare const RunState: Schema.Union<readonly [Schema.Struct<{
    readonly status: Schema.Literal<"queued">;
}>, Schema.Struct<{
    readonly status: Schema.Literal<"running">;
    readonly started_at: Schema.brand<Schema.String, "Timestamp">;
}>, Schema.Struct<{
    readonly status: Schema.Literal<"completed">;
    readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
    readonly completed_at: Schema.brand<Schema.String, "Timestamp">;
    readonly outcome: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"succeeded">;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"failed">;
        readonly message: Schema.NullOr<Schema.String>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"cancelled">;
    }>]>;
}>]>;
export declare const Run: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RunId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly origin: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"cells">;
        readonly cell_ids: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"code">;
        readonly code: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"runtime">;
    }>]>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"queued">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"running">;
        readonly started_at: Schema.brand<Schema.String, "Timestamp">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"completed">;
        readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly completed_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"succeeded">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"cancelled">;
        }>]>;
    }>]>;
}>;
export declare const Media: Schema.Struct<{
    readonly mimetype: Schema.String;
    readonly data: Schema.String;
}>;
export declare const Revision: Schema.Struct<{
    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
    readonly update: Schema.Number;
}>;
export declare const Position: Schema.Struct<{
    readonly line: Schema.Number;
    readonly character: Schema.Number;
}>;
export declare const Range: Schema.Struct<{
    readonly start: Schema.Struct<{
        readonly line: Schema.Number;
        readonly character: Schema.Number;
    }>;
    readonly end: Schema.Struct<{
        readonly line: Schema.Number;
        readonly character: Schema.Number;
    }>;
}>;
export declare const Related: Schema.Struct<{
    readonly cell_id: Schema.brand<Schema.String, "CellId">;
    readonly range: Schema.NullOr<Schema.Struct<{
        readonly start: Schema.Struct<{
            readonly line: Schema.Number;
            readonly character: Schema.Number;
        }>;
        readonly end: Schema.Struct<{
            readonly line: Schema.Number;
            readonly character: Schema.Number;
        }>;
    }>>;
    readonly message: Schema.String;
}>;
export declare const Error: Schema.Struct<{
    readonly kind: Schema.String;
    readonly message: Schema.String;
    readonly source: Schema.NullOr<Schema.String>;
    readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
    readonly range: Schema.NullOr<Schema.Struct<{
        readonly start: Schema.Struct<{
            readonly line: Schema.Number;
            readonly character: Schema.Number;
        }>;
        readonly end: Schema.Struct<{
            readonly line: Schema.Number;
            readonly character: Schema.Number;
        }>;
    }>>;
    readonly name: Schema.NullOr<Schema.String>;
    readonly traceback: Schema.NullOr<Schema.Struct<{
        readonly mimetype: Schema.String;
        readonly data: Schema.String;
    }>>;
    readonly related: Schema.$Array<Schema.Struct<{
        readonly cell_id: Schema.brand<Schema.String, "CellId">;
        readonly range: Schema.NullOr<Schema.Struct<{
            readonly start: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
            readonly end: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
        }>>;
        readonly message: Schema.String;
    }>>;
}>;
export declare const ExecutionFailedOutcome: Schema.Struct<{
    readonly kind: Schema.Literal<"failed">;
    readonly error: Schema.Struct<{
        readonly kind: Schema.String;
        readonly message: Schema.String;
        readonly source: Schema.NullOr<Schema.String>;
        readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
        readonly range: Schema.NullOr<Schema.Struct<{
            readonly start: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
            readonly end: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
        }>>;
        readonly name: Schema.NullOr<Schema.String>;
        readonly traceback: Schema.NullOr<Schema.Struct<{
            readonly mimetype: Schema.String;
            readonly data: Schema.String;
        }>>;
        readonly related: Schema.$Array<Schema.Struct<{
            readonly cell_id: Schema.brand<Schema.String, "CellId">;
            readonly range: Schema.NullOr<Schema.Struct<{
                readonly start: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
                readonly end: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
            }>>;
            readonly message: Schema.String;
        }>>;
    }>;
}>;
export declare const ExecutionSkippedOutcome: Schema.Struct<{
    readonly kind: Schema.Literal<"skipped">;
    readonly reason: Schema.String;
    readonly message: Schema.String;
    readonly related: Schema.$Array<Schema.Struct<{
        readonly cell_id: Schema.brand<Schema.String, "CellId">;
        readonly range: Schema.NullOr<Schema.Struct<{
            readonly start: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
            readonly end: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
        }>>;
        readonly message: Schema.String;
    }>>;
}>;
export declare const ExecutionOutcome: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"succeeded">;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"failed">;
    readonly error: Schema.Struct<{
        readonly kind: Schema.String;
        readonly message: Schema.String;
        readonly source: Schema.NullOr<Schema.String>;
        readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
        readonly range: Schema.NullOr<Schema.Struct<{
            readonly start: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
            readonly end: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
        }>>;
        readonly name: Schema.NullOr<Schema.String>;
        readonly traceback: Schema.NullOr<Schema.Struct<{
            readonly mimetype: Schema.String;
            readonly data: Schema.String;
        }>>;
        readonly related: Schema.$Array<Schema.Struct<{
            readonly cell_id: Schema.brand<Schema.String, "CellId">;
            readonly range: Schema.NullOr<Schema.Struct<{
                readonly start: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
                readonly end: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
            }>>;
            readonly message: Schema.String;
        }>>;
    }>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"cancelled">;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"skipped">;
    readonly reason: Schema.String;
    readonly message: Schema.String;
    readonly related: Schema.$Array<Schema.Struct<{
        readonly cell_id: Schema.brand<Schema.String, "CellId">;
        readonly range: Schema.NullOr<Schema.Struct<{
            readonly start: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
            readonly end: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
        }>>;
        readonly message: Schema.String;
    }>>;
}>]>;
export declare const ExecutionQueued: Schema.Struct<{
    readonly status: Schema.Literal<"queued">;
}>;
export declare const ExecutionRunning: Schema.Struct<{
    readonly status: Schema.Literal<"running">;
    readonly started_at: Schema.brand<Schema.String, "Timestamp">;
}>;
export declare const ExecutionCompleted: Schema.Struct<{
    readonly status: Schema.Literal<"completed">;
    readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
    readonly completed_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
    readonly outcome: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"succeeded">;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"failed">;
        readonly error: Schema.Struct<{
            readonly kind: Schema.String;
            readonly message: Schema.String;
            readonly source: Schema.NullOr<Schema.String>;
            readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
            readonly range: Schema.NullOr<Schema.Struct<{
                readonly start: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
                readonly end: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
            }>>;
            readonly name: Schema.NullOr<Schema.String>;
            readonly traceback: Schema.NullOr<Schema.Struct<{
                readonly mimetype: Schema.String;
                readonly data: Schema.String;
            }>>;
            readonly related: Schema.$Array<Schema.Struct<{
                readonly cell_id: Schema.brand<Schema.String, "CellId">;
                readonly range: Schema.NullOr<Schema.Struct<{
                    readonly start: Schema.Struct<{
                        readonly line: Schema.Number;
                        readonly character: Schema.Number;
                    }>;
                    readonly end: Schema.Struct<{
                        readonly line: Schema.Number;
                        readonly character: Schema.Number;
                    }>;
                }>>;
                readonly message: Schema.String;
            }>>;
        }>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"cancelled">;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"skipped">;
        readonly reason: Schema.String;
        readonly message: Schema.String;
        readonly related: Schema.$Array<Schema.Struct<{
            readonly cell_id: Schema.brand<Schema.String, "CellId">;
            readonly range: Schema.NullOr<Schema.Struct<{
                readonly start: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
                readonly end: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
            }>>;
            readonly message: Schema.String;
        }>>;
    }>]>;
    readonly depends_on: Schema.$Record<Schema.String, Schema.NullOr<Schema.Struct<{
        readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
        readonly update: Schema.Number;
    }>>>;
}>;
export declare const ExecutionState: Schema.Union<readonly [Schema.Struct<{
    readonly status: Schema.Literal<"queued">;
}>, Schema.Struct<{
    readonly status: Schema.Literal<"running">;
    readonly started_at: Schema.brand<Schema.String, "Timestamp">;
}>, Schema.Struct<{
    readonly status: Schema.Literal<"completed">;
    readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
    readonly completed_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
    readonly outcome: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"succeeded">;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"failed">;
        readonly error: Schema.Struct<{
            readonly kind: Schema.String;
            readonly message: Schema.String;
            readonly source: Schema.NullOr<Schema.String>;
            readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
            readonly range: Schema.NullOr<Schema.Struct<{
                readonly start: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
                readonly end: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
            }>>;
            readonly name: Schema.NullOr<Schema.String>;
            readonly traceback: Schema.NullOr<Schema.Struct<{
                readonly mimetype: Schema.String;
                readonly data: Schema.String;
            }>>;
            readonly related: Schema.$Array<Schema.Struct<{
                readonly cell_id: Schema.brand<Schema.String, "CellId">;
                readonly range: Schema.NullOr<Schema.Struct<{
                    readonly start: Schema.Struct<{
                        readonly line: Schema.Number;
                        readonly character: Schema.Number;
                    }>;
                    readonly end: Schema.Struct<{
                        readonly line: Schema.Number;
                        readonly character: Schema.Number;
                    }>;
                }>>;
                readonly message: Schema.String;
            }>>;
        }>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"cancelled">;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"skipped">;
        readonly reason: Schema.String;
        readonly message: Schema.String;
        readonly related: Schema.$Array<Schema.Struct<{
            readonly cell_id: Schema.brand<Schema.String, "CellId">;
            readonly range: Schema.NullOr<Schema.Struct<{
                readonly start: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
                readonly end: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
            }>>;
            readonly message: Schema.String;
        }>>;
    }>]>;
    readonly depends_on: Schema.$Record<Schema.String, Schema.NullOr<Schema.Struct<{
        readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
        readonly update: Schema.Number;
    }>>>;
}>]>;
export declare const Execution: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "ExecutionId">;
    readonly run_id: Schema.NullOr<Schema.brand<Schema.String, "RunId">>;
    readonly runtime_id: Schema.NullOr<Schema.brand<Schema.String, "RuntimeId">>;
    readonly caused_by_id: Schema.NullOr<Schema.brand<Schema.String, "ExecutionId">>;
    readonly cell_id: Schema.NullOr<Schema.brand<Schema.String, "CellId">>;
    readonly code_fingerprint: Schema.brand<Schema.String, "CodeFingerprint">;
    readonly created_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"queued">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"running">;
        readonly started_at: Schema.brand<Schema.String, "Timestamp">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"completed">;
        readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly completed_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"succeeded">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly error: Schema.Struct<{
                readonly kind: Schema.String;
                readonly message: Schema.String;
                readonly source: Schema.NullOr<Schema.String>;
                readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
                readonly range: Schema.NullOr<Schema.Struct<{
                    readonly start: Schema.Struct<{
                        readonly line: Schema.Number;
                        readonly character: Schema.Number;
                    }>;
                    readonly end: Schema.Struct<{
                        readonly line: Schema.Number;
                        readonly character: Schema.Number;
                    }>;
                }>>;
                readonly name: Schema.NullOr<Schema.String>;
                readonly traceback: Schema.NullOr<Schema.Struct<{
                    readonly mimetype: Schema.String;
                    readonly data: Schema.String;
                }>>;
                readonly related: Schema.$Array<Schema.Struct<{
                    readonly cell_id: Schema.brand<Schema.String, "CellId">;
                    readonly range: Schema.NullOr<Schema.Struct<{
                        readonly start: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                        readonly end: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                    }>>;
                    readonly message: Schema.String;
                }>>;
            }>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"cancelled">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"skipped">;
            readonly reason: Schema.String;
            readonly message: Schema.String;
            readonly related: Schema.$Array<Schema.Struct<{
                readonly cell_id: Schema.brand<Schema.String, "CellId">;
                readonly range: Schema.NullOr<Schema.Struct<{
                    readonly start: Schema.Struct<{
                        readonly line: Schema.Number;
                        readonly character: Schema.Number;
                    }>;
                    readonly end: Schema.Struct<{
                        readonly line: Schema.Number;
                        readonly character: Schema.Number;
                    }>;
                }>>;
                readonly message: Schema.String;
            }>>;
        }>]>;
        readonly depends_on: Schema.$Record<Schema.String, Schema.NullOr<Schema.Struct<{
            readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
            readonly update: Schema.Number;
        }>>>;
    }>]>;
}>;
