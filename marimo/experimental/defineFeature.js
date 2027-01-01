/* Copyright 2026 Marimo. All rights reserved. */
export function defineFeature({ objects = [], catalog, notebook, groups = [], }) {
    return {
        objects,
        groups,
        catalogEndpoints: catalog?.endpoints ?? [],
        notebookEndpoints: notebook?.endpoints ?? [],
    };
}
