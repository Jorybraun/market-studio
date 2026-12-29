import type { GraphDefinition, GraphLayout } from "../workflow/contract";
import type { GraphRef } from "../workflow/graph";
import { digest } from "../workflow/json";
import type { WorkflowStorage } from "../workflow/storage";

// Only fingerprints of the retired automatically saved r1 definitions from
// e19038e, including the alternate contact configuration. No executable graphs.
// Preserve layout changes, edited copies and every later revision.
const retired = new Set([
  "ffb4c952b5ce5d854a8f5b27e54945bf8df7439614f98d9d2b878c2d19f6c2d4",
  "d429f6351257d09cfce6f97cdc0e6c72e02f94a76b46e78a4ea1707c4b59971b",
  "84a794a513ff10ec01319e6cca116637b0b48a4fc96b207f7b56ed377edbf23a",
  "61fd2fcd17e0027c3fbb356c181ff0a2cbe60e019f44e0cc3dd65968e77f0636",
  "3089e08d3d10db055ffc58da05736e7749a9ccf409385af7835287bd742139e7",
  "57163c4dc2ab2a2481e3afbd9ca763b857e9dd0b1ed7b8bfbce6fbe57c6db099",
  "eba137fd31667a4448c7ed10ed693ecc17cdae53dc7da42b955bfedb07c4a91a",
  "04215eef7904b1b9745ed0080452863f945b1751c907e257f3f85303a0ae64f1",
  "aaf18611522df6766b0d8165b0637743e80e6fb21469dac04335102d45075cf8",
  "3e6b8e891f0f29c5d1a203179f5de457b27e0e1759f1c40696cc27fdd191d1d5",
  "9a7ce272c7a7ba29f5086c42db16ed612ca5ddd5533d55f64351e6e85649d36d",
  "bcde502cab2ed31c26363b59ebc2ff4d10226d67feda2353a8f851a0a9cfe58b",
]);

export async function isRetired(
  storage: Pick<WorkflowStorage, "graph" | "layout">,
  ref: GraphRef,
  definition?: GraphDefinition,
  layout?: GraphLayout,
): Promise<boolean> {
  if (ref.revision !== 1) return false;
  const saved = definition ?? (await storage.graph(ref));
  if (!saved || !retired.has(digest(saved))) return false;
  return Object.keys(layout ?? (await storage.layout(ref))).length === 0;
}
