/* Copyright 2026 Marimo. All rights reserved. */
import { defineFeature } from "../experimental/defineFeature.js";
import { makeGroup } from "../internal/http.js";
/** Define a marimo host extension scoped to one notebook. */
export function defineHostExtension(extension) {
    const { name, record, endpoints } = extension;
    const prefix = `/extensions/${name}/notebooks/:notebook_id`;
    const group = makeGroup(name, ...endpoints).prefix(prefix);
    return {
        name,
        ...defineFeature({
            groups: [group],
            objects: [{ kind: name, put: record, streams: ["notebook"] }],
        }),
    };
}
