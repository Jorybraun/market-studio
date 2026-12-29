import {
  createOperationCatalog,
  type OperationDependencies,
} from "../../workflow-operations";
import { toJson } from "../../workflow-operations/define";
import { digest } from "../../workflow-operations/values";
import { createAgentModels } from "./agents";
import { createJev, jevVersionHash } from "./jev";
import { createResearchModels } from "./research";

// Keep the deployment fingerprint identical for execution and replay.
// This is the original operation-version encoding, not workflow/json's digest.
export function deploymentVersions({
  decisionModels,
  researchModels,
}: OperationDependencies) {
  return {
    data: "live",
    ...(decisionModels && { jev: jevVersionHash }),
    ...Object.fromEntries(
      Array.from(researchModels ?? [], ([key, { version }]) => [
        "research:" + key,
        digest(toJson(version)),
      ]),
    ),
  };
}

function offline(): never {
  throw Error("Offline replay cannot dispatch a request");
}

// Rebuild only the shipped Gateway versions. No credentials, saved hashes,
// caller-supplied model names or guessed custom prices enter this catalogue.
// ReplayHost resolves effects from the journal without entering callbacks.
// Refuse egress even if a connector is accidentally invoked outside an effect.
export function replayProfile({
  findData,
  ingest,
}: Pick<OperationDependencies, "findData" | "ingest">) {
  const dependencies: OperationDependencies = {
    findData,
    ingest,
    readPage: offline,
    searchRegister: offline,
    lookupCompany: offline,
    driveSources: offline,
    agentModels: createAgentModels({ fetch: offline }),
    researchModels: createResearchModels({ fetch: offline }),
    decisionModels: new Map([[jevVersionHash, createJev({ fetch: offline })]]),
  };
  return {
    catalog: createOperationCatalog(dependencies),
    dependencies: deploymentVersions(dependencies),
  };
}
