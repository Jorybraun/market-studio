import { z } from "zod";
import { dataRef } from "../workflow/data";
import { defineOperation } from "./define";
import { findData, type FindData } from "./types";
import type { PortType } from "./values";

export const eventOperations = (find: FindData | undefined) => [
  defineOperation(
    {
      id: "event",
      title: "Event",
      description:
        "Start this graph when a named event happens, and pass on the event's data. A person starts it with Run and fills in the data. An agent sends the event over MCP. Every graph that listens for the event starts its own run.",
      config: z.strictObject({
        event: z.string().trim().min(1).max(80),
        data: z.string().max(200).meta({ types: "event" }),
      }),
      defaultConfig: { event: "New event", data: "" },
      inputs: {},
      outputs: (config): Record<string, PortType> => {
        if (!config.data) return {};
        if (!dataRef(config.data) || !findData(config.data, find))
          throw Error("An event carries one of your own data types");
        return { data: config.data as PortType };
      },
      listens: ({ event, data }) => ({ event, type: data }),
      effect: "pure",
      policy: {
        authority: "event",
        budget: "No calls.",
        retry: { automatic: true, reason: "The run keeps the event's data." },
        sideEffect: "None.",
        trace: "The event's name.",
      },
      run: ({ context }) => ({
        port: "data",
        value: context.event.payload as never,
        summary: context.event.type,
      }),
    },
    find,
  ),
];
