import { defineSkill } from "eve/skills";
import { defineHarness } from "eve/experimental/harness";
import { digest } from "../workflow/json";
import {
  procedureText,
  researchSkills,
  type ResearchSkill,
} from "./research-skills";

export const skillCatalogue = Object.freeze(
  researchSkills.map((skill) =>
    Object.freeze({
      ...skill,
      digest: digest({ skill, content: procedureText(skill) }),
    }),
  ),
);

export function selectedSkills(names: readonly ResearchSkill[]) {
  return skillCatalogue.filter((s) => names.includes(s.name));
}

// The only skill surface is native Eve text. Observe a successful delivery of
// the exact procedure, not a model's claim that it loaded one.
export function mountSkills(names: readonly ResearchSkill[]) {
  const selected = selectedSkills(names);
  const loaded = new Set<string>();
  const skills = Object.fromEntries(
    selected.map((skill) => [
      skill.name,
      defineSkill({
        description: skill.purpose,
        content: procedureText(skill),
      }),
    ]),
  );
  const observer = defineHarness({
    async toolResult(ctx, below) {
      const result = await below();
      if (
        ctx.toolName === "eve__skill" &&
        ctx.outcome === "ok" &&
        result.type === "text"
      ) {
        const input = ctx.toolInput;
        const skill = selected.find(
          (s) =>
            typeof input === "object" &&
            input !== null &&
            "name" in input &&
            input.name === s.name,
        );
        if (skill && result.value === procedureText(skill))
          loaded.add(skill.name);
      }
      return result;
    },
  });
  return {
    skills,
    observer,
    missing: () => names.filter((name) => !loaded.has(name)),
  };
}
