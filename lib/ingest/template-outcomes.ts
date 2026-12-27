export const outcomes = {
  example: "Interested owner · asks for an example",
  process: "Interested owner · asks how it works",
  interested: "Interested owner · no specific request",
  information: "Information request only",
  declined: "Not interested",
  silence: "No reply",
  automatic: "Automatic reply",
  wrongOwner: "Wrong owner / referral",
  bounce: "Hard bounce",
  agency: "Agency restriction",
  optOut: "Opt-out / complaint",
};

export type Outcome = keyof typeof outcomes;

export function latestThreads<T extends { reference: string }>(rows: T[]) {
  return new Map(rows.map((row) => [row.reference, row]));
}

export function nextStep(outcome: Outcome) {
  switch (outcome) {
    case "optOut":
    case "agency":
      return "Stop across channels. No colleague workaround.";
    case "bounce":
      return "Suppress the address and inspect delivery.";
    case "wrongOwner":
      return "Check ownership. No inherited permission.";
    case "automatic":
    case "silence":
      return "Need unknown. No follow-up without fresh evidence.";
    case "declined":
      return "End this approach.";
    case "information":
      return "Clarify intent. Not qualified interest.";
    default:
      return "Review manually. Interest is not a commercial outcome.";
  }
}
