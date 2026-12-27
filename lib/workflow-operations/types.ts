import { z } from "zod";
import {
  baseType,
  dataRef,
  listOf,
  recordSchema,
  resultsOf,
  type DataDefinition,
} from "../workflow/data";
import { portTypes, type PortType } from "./values";

export type FindData = (
  data: string,
  revision: number,
) => DataDefinition | undefined;

export function findData(type: string, find: FindData | undefined) {
  const ref = dataRef(baseType(type));
  if (!ref) return;
  const found = find?.(ref.data, ref.revision);
  if (!found) throw Error("Unknown data: " + baseType(type));
  return found;
}

/** The schema of a built-in type, a person's data type, or a list of either. */
export function typeSchema(type: string, find?: FindData): z.ZodType {
  if (Object.hasOwn(portTypes, type)) return portTypes[type as PortType];
  const base = baseType(type);
  if (base !== type) {
    const value = typeSchema(base, find);
    if (type === listOf(base))
      return z.array(
        z.strictObject({ key: z.string().min(1).max(200), value }),
      );
    if (type === resultsOf(base))
      return z.array(
        z.discriminatedUnion("status", [
          z.strictObject({
            key: z.string(),
            status: z.literal("complete"),
            value,
          }),
          z.strictObject({
            key: z.string(),
            status: z.enum(["failed", "skipped", "cancelled"]),
            error: z.json(),
          }),
        ]),
      );
  }
  const data = findData(type, find);
  if (!data) throw Error("Unknown type: " + (type || "choose one"));
  return recordSchema(data);
}
