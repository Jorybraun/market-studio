import { researchRows } from "../../app/components/graph-studio/research-list";
import type { ReviewedList } from "../../app/components/graph-studio/review-dashboard";
import { runDataMode } from "../../app/components/graph-studio/model";
import { portTypes } from "../workflow-operations/values";
import { digest } from "./json";
import type { Run, WorkflowStorage } from "./storage";

export async function approvedLists(
  storage: WorkflowStorage,
  runs: { run: Run; number: number }[],
) {
  const lists: {
    entry: ReviewedList;
    scope: string;
    approvedAt: number;
  }[] = [];
  for (const { run, number } of runs) {
    if (run.status !== "complete") continue;
    for (const hold of await storage.holds(run.id)) {
      if (hold.kind !== "wait" || hold.decision?.choice !== "approved")
        continue;
      const packet = portTypes.packet.safeParse(hold.payload).data;
      if (!packet) continue;
      const rows = researchRows(packet);
      // The same packet can be accepted at two different holds.
      const review = digest({
        run: run.id,
        hold: hold.id,
        packet: packet.id,
        list: packet.market.name,
        question: packet.market.question,
        rows,
      });
      lists.push({
        scope: digest(packet.market),
        approvedAt: Date.parse(hold.decision.at),
        entry: {
          review,
          run: run.id,
          number,
          graph: run.graph,
          revision: run.revision,
          dataMode: runDataMode(run.manifest?.dependencies?.data),
          listName: packet.market.name,
          question: packet.market.question,
          rows,
        },
      });
    }
  }
  return lists;
}
export type ApprovedList = Awaited<ReturnType<typeof approvedLists>>[number];
