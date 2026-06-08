/* ============================================================
   VAULT STORE — in-memory vault with JSON persistence.
   At ~165 sections this needs no database (per the design plan):
   the whole vault lives in memory and is mirrored to a JSON file.
   ============================================================ */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { VaultFile } from "./types.js";

export class VaultStore {
  private files: VaultFile[] = [];
  constructor(private readonly persistPath?: string) {
    if (persistPath && existsSync(persistPath)) {
      try {
        this.files = JSON.parse(readFileSync(persistPath, "utf8")) as VaultFile[];
      } catch {
        this.files = [];
      }
    }
  }

  list(): VaultFile[] {
    return this.files;
  }

  get(id: string): VaultFile | undefined {
    return this.files.find((f) => f.id === id);
  }

  /** Add files (replacing any with the same id), then persist. */
  add(files: VaultFile[]): void {
    for (const f of files) {
      const i = this.files.findIndex((x) => x.id === f.id);
      if (i >= 0) this.files[i] = f;
      else this.files.push(f);
    }
    this.flush();
  }

  remove(id: string): boolean {
    const before = this.files.length;
    this.files = this.files.filter((f) => f.id !== id);
    const changed = this.files.length !== before;
    if (changed) this.flush();
    return changed;
  }

  clear(): void {
    this.files = [];
    this.flush();
  }

  /** Resolve a set of file ids to files; empty/undefined = whole vault. */
  resolve(fileIds?: string[]): VaultFile[] {
    if (!fileIds || fileIds.length === 0) return this.files;
    const set = new Set(fileIds);
    return this.files.filter((f) => set.has(f.id));
  }

  private flush(): void {
    if (!this.persistPath) return;
    mkdirSync(dirname(this.persistPath), { recursive: true });
    writeFileSync(this.persistPath, JSON.stringify(this.files, null, 2), "utf8");
  }
}
