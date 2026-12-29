import { skillCatalogue } from "../../lib/agents/eve-skills";
import { procedureText } from "../../lib/agents/research-skills";
import { digest } from "../../lib/workflow/json";
import { expect, test } from "vitest";
import { createOperationCatalog } from "../../lib/workflow-operations";
test("procedures cannot grant tools or spend and are pinned separately from legacy specialist cards", () => {
  const catalog = createOperationCatalog();
  const current = catalog.get("company-specialist@2")!;
  const original = catalog.get("company-specialist@1")!;
  const config = current.defaultConfig;
  expect(original.config.safeParse(config).success).toBe(false);
  expect(original.defaultConfig).not.toHaveProperty("skills");
  const pin = current.pin!(config);
  expect(pin).not.toBe(original.pin!(original.defaultConfig));
  expect(pin).not.toBe(current.pin!({ ...config, skills: ["automation-v1"] }));
  expect(current.grants).toEqual(["model.call"]);
  for (const settings of [
    { skills: ["challenge-v1"] },
    { skills: ["handoff-v1", "handoff-v1"] },
    { skills: ["handoff-v2"] },
    { skills: [] },
    { skills: ["automation-v1"], maxSteps: 4 },
  ]) {
    expect(current.config.safeParse({ ...config, ...settings }).success).toBe(
      false,
    );
  }
  for (const { digest: pin, ...skill } of skillCatalogue) {
    expect(pin).toBe(digest({ skill, content: procedureText(skill) }));
  }
});
