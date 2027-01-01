/* Copyright 2026 Marimo. All rights reserved. */
import { SchemaAST } from "effect";
import { makeApi } from "./api/Host.js";
import * as Notebook from "./api/Notebook.js";
import { Custom, derive } from "./model/Events.js";
import { objects as stableObjects } from "./Objects.js";
function assertUnique(label, names) {
    const seen = new Set();
    for (const name of names) {
        if (seen.has(name)) {
            throw new Error(`Duplicate ${label}: ${name}`);
        }
        seen.add(name);
    }
}
function validatePayloads(objects) {
    // The Python adapter selects the event by payload class.
    const owners = new Map();
    function register(owner, ast) {
        const identifier = SchemaAST.resolveIdentifier(ast);
        const key = identifier ?? ast;
        const previous = owners.get(key);
        if (previous !== undefined) {
            throw new Error(`${previous} and ${owner} share a payload schema`);
        }
        owners.set(key, owner);
        return identifier;
    }
    register("custom", Custom.ast);
    for (const object of objects) {
        const { kind } = object;
        register(kind, object.put.ast);
        if (!object.patch && !object.post) {
            continue;
        }
        for (const operation of ["patch", "post"]) {
            const payload = object[operation];
            if (!payload) {
                continue;
            }
            const owner = `${kind}.${operation}`;
            const identifier = register(owner, payload.ast);
            if (!identifier) {
                throw new Error(`${owner} requires a named payload schema`);
            }
            if (payload.fields.id.ast !== object.put.fields.id.ast) {
                throw new Error(`${owner} must use the id schema of ${kind}`);
            }
        }
    }
}
export function makeHostContract(features) {
    const objects = [
        ...stableObjects,
        ...features.flatMap((feature) => feature.objects),
    ];
    const events = derive(objects);
    assertUnique("event name", events.Event.members.map((member) => member.fields.event.literal));
    validatePayloads(objects);
    const notebookGroup = Notebook.group(events.NotebookStreamEvent, ...features.flatMap((feature) => feature.notebookEndpoints));
    const catalogEndpoints = features.flatMap((feature) => feature.catalogEndpoints);
    const groups = features.flatMap((feature) => feature.groups);
    assertUnique("endpoint group", [
        "Host",
        notebookGroup.identifier,
        ...groups.map((group) => group.identifier),
    ]);
    const Api = makeApi(events, catalogEndpoints, notebookGroup, ...groups);
    return { Api, events, notebookGroup };
}
