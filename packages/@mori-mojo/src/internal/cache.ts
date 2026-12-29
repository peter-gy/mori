/**
 * Bounded per-document LRU cache for compiled Mojo `.o` object files.
 *
 * Evicted object files are deleted from the document's temporary directory; a later lookup
 * misses cleanly and triggers a transparent recompile.
 *
 * @module
 */
import * as NodeFs from "node:fs";
import type * as Codegen from "../Codegen.ts";

const defaultMaxEntries = 64;
const defaultMaxBytes = 128 * 1024 * 1024;

export interface CacheLimits {
  readonly maxEntries?: number | undefined;
  readonly maxBytes?: number | undefined;
}

export interface CacheEntry {
  readonly objPath: string;
  readonly bytes: number;
  readonly unit: Codegen.GeneratedUnit;
}

/** LRU cache keyed by content-addressed `unitKey`. */
export class ObjectCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private totalBytes = 0;

  constructor(limits: CacheLimits = {}) {
    this.maxEntries = Math.max(1, limits.maxEntries ?? defaultMaxEntries);
    this.maxBytes = Math.max(1, limits.maxBytes ?? defaultMaxBytes);
  }

  get(unitKey: string): CacheEntry | undefined {
    const entry = this.entries.get(unitKey);

    if (entry === undefined) {
      return undefined;
    }
    if (!NodeFs.existsSync(entry.objPath)) {
      this.entries.delete(unitKey);
      this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);

      return undefined;
    }
    this.entries.delete(unitKey);
    this.entries.set(unitKey, entry);

    return entry;
  }

  put(unitKey: string, objPath: string, unit: Codegen.GeneratedUnit): void {
    let bytes: number;

    try {
      bytes = NodeFs.statSync(objPath).size;
    } catch {
      return;
    }
    const prev = this.entries.get(unitKey);

    if (prev !== undefined) {
      this.totalBytes = Math.max(0, this.totalBytes - prev.bytes);
      this.entries.delete(unitKey);
    }
    this.entries.set(unitKey, { objPath, bytes, unit });
    this.totalBytes += bytes;

    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldestKey = this.entries.keys().next().value;

      if (oldestKey === undefined) {
        break;
      }
      const oldest = this.entries.get(oldestKey);

      this.entries.delete(oldestKey);
      if (oldest !== undefined) {
        this.totalBytes = Math.max(0, this.totalBytes - oldest.bytes);
        try {
          NodeFs.rmSync(oldest.objPath, { force: true });
        } catch {
          // Ignore removal races on evicted temp files.
        }
      }
    }
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}
