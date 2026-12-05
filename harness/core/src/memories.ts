/**
 * The user's saved memories, kept by AmphionLive in one file for every host: a JSON array of
 * one-line strings, which the user can read and edit. The trained models add and remove
 * them with the `memory` tool and are given the list when a voice session starts.
 */
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import type {MemoryStore} from './types.js';

/** The memories file in the directory of the user's AmphionLive config file. */
export function memoriesBeside(configFile: string): MemoryStore {
  return new MemoryFile(join(dirname(configFile), 'memories.json'));
}

/** A memory as it is kept and matched: one line, without surrounding space. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export class MemoryFile implements MemoryStore {
  // Edits in this process run one at a time, so none is lost to another's write.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly path: string) {}

  /**
   * The saved memories, one line each, as the model is given them and quotes them back;
   * an entry edited by hand onto several lines or with doubled spaces reads as one line.
   */
  async list(): Promise<string[]> {
    let text: string;
    try {
      // An editor may have saved it with a byte-order mark.
      text = (await readFile(this.path, 'utf8')).replace(/^\uFEFF/, '');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    if (!text.trim()) return [];
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      // Not the parser's message, which can quote the file.
      throw new Error(`${this.path} is not valid JSON`);
    }
    if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
      throw new Error(`${this.path} is not a JSON array of strings`);
    }
    return [...new Set(value.map(oneLine).filter(Boolean))];
  }

  /** Saves `text` unless the same memory is already saved. */
  add(text: string): Promise<void> {
    return this.edit(memories => {
      const memory = oneLine(text);
      if (memory && !memories.includes(memory)) memories.push(memory);
      return memories;
    }).then(() => undefined);
  }

  /** Removes the memory with exactly this text; false when none matches. */
  remove(text: string): Promise<boolean> {
    let removed = false;
    return this.edit(memories => {
      const index = memories.indexOf(oneLine(text));
      removed = index >= 0;
      if (removed) memories.splice(index, 1);
      return memories;
    }).then(() => removed);
  }

  private edit(change: (memories: string[]) => string[]): Promise<void> {
    const next = this.queue.then(async () => {
      const before = await this.list();
      const after = change([...before]);
      if (after.length === before.length && after.every((m, i) => m === before[i])) return;
      await mkdir(dirname(this.path), {recursive: true});
      // Written whole and renamed into place, so a reader never sees half a file.
      const temporary = `${this.path}.${process.pid}.tmp`;
      await writeFile(temporary, `${JSON.stringify(after, null, 2)}\n`);
      await rename(temporary, this.path);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}
