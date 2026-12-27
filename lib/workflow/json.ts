import { createHash } from "node:crypto";
import { z } from "zod";
import type { Json } from "./contract";

const schema = z.json();

export function toJson(value: unknown): Json {
  const text = JSON.stringify(value);
  if (text === undefined) throw Error("Expected a JSON value");
  return schema.parse(JSON.parse(text));
}

function sorted(value: Json): Json {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  );
}

export const digest = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(sorted(toJson(value))))
    .digest("hex");
