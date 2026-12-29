// Content only. Studio, MCP and the agent use these same versioned procedures.
// Publish a new name to change a procedure. Saved graphs keep their selection.
function procedure<const N extends string>(
  name: N,
  purpose: string,
  tools: readonly string[],
  evidence: string,
  stop: string,
  evaluation: string,
) {
  return Object.freeze({
    name,
    purpose,
    tools: Object.freeze([...tools]),
    evidence,
    stop,
    evaluation,
  });
}
const checked = ["inspect_evidence", "inspect_contrary"];
export const researchSkills = Object.freeze([
  procedure(
    "handoff-v1",
    "Trace a handoff between business teams.",
    checked,
    "Find a dated passage naming the sending role, receiving role or system, and what changes hands. Check the same site and process against a competing explanation. Separate observed steps from inferred ones.",
    "Abstain if the company, site or handoff is ambiguous. Never infer a person's habits or intent.",
    "A reviewer can locate the cited transfer and identify the missing step that the next check would resolve.",
  ),
  procedure(
    "automation-v1",
    "Check whether an existing system removes a manual step.",
    [...checked, "inspect_coverage"],
    "Read source coverage. Compare the claimed manual step with a dated integration or rollout for the same process and site. Distinguish exceptions from the usual path.",
    "Abstain if only a vendor claim, a post or a bot reply describes the rollout. Seek independent confirmation.",
    "A verified change in the automated step changes the follow-up. A new description of the same step alone does not.",
  ),
  procedure(
    "challenge-v1",
    "Challenge a previous specialist's recommendation.",
    [...checked, "inspect_handoff"],
    "Inspect the previous handoff as a hypothesis. Independently read the checked evidence on both sides. Identify the strongest alternative and a specific observation that would disprove it.",
    "Abstain when the earlier handoff or independent support is missing, or its scope differs.",
    "The review cites checked passages directly and names a distinct next check. The earlier recommendation cannot serve as a citation.",
  ),
] as const);

export type ResearchSkill = (typeof researchSkills)[number]["name"];
export function procedureText(skill: (typeof researchSkills)[number]) {
  return [
    skill.purpose,
    "Use only these inspection tools when available. " +
      skill.tools.join(", ") +
      ".",
    skill.evidence,
    skill.stop,
    skill.evaluation,
  ].join("\n\n");
}
