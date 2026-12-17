type Entry<T> = { version: string; value: Promise<T> };

export class VersionedCache<T> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(private readonly maxEntries: number) {}

  get(id: string, version: string, load: () => Promise<T>): Promise<T> {
    const held = this.entries.get(id);
    if (held?.version === version) {
      this.keep(id, held);
      return held.value;
    }

    const entry: Entry<T> = { version, value: load() };
    this.keep(id, entry);
    entry.value.then(
      (value) => {
        if (value === null) this.drop(id, entry);
      },
      () => this.drop(id, entry),
    );
    return entry.value;
  }

  get size(): number {
    return this.entries.size;
  }

  private keep(id: string, entry: Entry<T>): void {
    this.entries.delete(id);
    this.entries.set(id, entry);
    if (this.entries.size <= this.maxEntries) return;
    const oldest = this.entries.keys().next().value;
    if (oldest !== undefined) this.entries.delete(oldest);
  }

  private drop(id: string, entry: Entry<T>): void {
    if (this.entries.get(id) === entry) this.entries.delete(id);
  }
}
