/**
 * Adjust the document Effect generates for consumers in other languages.
 *
 * Request bodies stay closed and other objects are open, descriptions sit
 * beside the schema they describe, and each problem requires its `status` and
 * `title`.
 */
export declare function forGenerators(spec: Record<string, unknown>): {
    components: {
        schemas: {
            [k: string]: unknown;
        };
    };
};
