import type { search } from "../source";

// The server supplies these. A missing dependency stops its operation with an
// explicit error and never falls back to sample data.
export type OperationDependencies = {
  // Companies House advanced search from lib/source.
  searchRegister?: typeof search;
};

export function need<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw Error("Not connected: " + name);
  return value;
}
