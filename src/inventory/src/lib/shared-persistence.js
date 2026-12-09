import { diffInventoryValue } from './persistence.js';
import { sharedJson } from './shared-api.js';

const clone = (value) => value === undefined ? undefined : structuredClone(value);

export class SharedPersistence {
  #seen = new Map();
  #initialValues = null;
  #tail = Promise.resolve();

  async init() {
    await this.#tail;
    const { values } = await sharedJson('/values');
    this.#initialValues = values;
    this.#seen.clear();
  }

  async read(key) {
    const initial = this.#initialValues;
    const usesInitial = initial && /^inv:[a-z]+:v[12]$/.test(key) && !this.#seen.has(key);
    const value = usesInitial ? (initial[key] ?? null) : (await sharedJson('/value?key=' + encodeURIComponent(key))).value;
    this.#seen.set(key, clone(value));
    return value;
  }

  write(key, value) { return this.writeMany([[key, value]]); }
  delete(key) { return this.writeMany([[key, null]]); }

  writeMany(entries) {
    const values = entries.map(([key, value]) => [key, clone(value)]);
    const run = this.#tail.then(async () => {
      const changes = [];
      for (const [key, value] of values) {
        if (!this.#seen.has(key)) await this.read(key);
        const patch = diffInventoryValue(this.#seen.get(key), value, [key]);
        if (patch) changes.push({ key, patch });
      }
      if (!changes.length) return;
      await sharedJson('/commit', { id: crypto.randomUUID(), changes });
      for (const [key, value] of values) this.#seen.set(key, value);
    });
    this.#tail = run.catch(() => {});
    return run;
  }
}
