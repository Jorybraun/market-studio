import type { Json, Operation } from "./contract";
import type { Effect } from "./storage";

// Only an installed operation can nominate a digest. A matching output also
// needs a successful model receipt at that exact path in this run. Rebuilt
// on each walk, including restored outcomes, never serialized into inputs.
export class ModelEvidence {
  private readonly records = new Map<
    string,
    { path: readonly string[]; key: string; model: string; fixture: boolean }[]
  >();

  constructor(
    private readonly mode: string | undefined,
    private readonly lookup: (
      path: readonly string[],
      key: string,
    ) => Promise<Effect | undefined>,
  ) {}

  observe(operation: Operation, path: readonly string[], value: Json) {
    if (!operation.modelEvidence || operation.effect !== "model") return;
    for (const { fingerprint, ...record } of operation.modelEvidence(value)) {
      const prior = this.records.get(fingerprint) ?? [];
      prior.push({ path, ...record });
      this.records.set(fingerprint, prior);
    }
  }

  readonly has = async (fingerprint: string) => {
    for (const { path, key, model, fixture } of this.records.get(fingerprint) ??
      []) {
      if (this.mode !== (fixture ? "test" : "live")) continue;
      const effect = await this.lookup(path, key);
      if (
        effect?.state !== "done" ||
        effect.grant !== "model.call" ||
        typeof effect.value !== "string"
      )
        continue;
      const r = effect.receipt;
      if (
        !r ||
        typeof r !== "object" ||
        Array.isArray(r) ||
        r.model !== model ||
        typeof r.id !== "string"
      )
        continue;
      const id = r.id.trim();
      if (
        !id ||
        /^(not reported|unknown)$/i.test(id) ||
        (!fixture && /^(local|test|fixture|simulat)/i.test(id))
      )
        continue;
      return true;
    }
    return false;
  };
}
