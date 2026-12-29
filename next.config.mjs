import { withWorkflow } from "workflow/next";

const config = {
  devIndicators: false,
  serverExternalPackages: ["quickjs-emscripten", "pg", "eve"],
  experimental: { cpus: 1 },
  outputFileTracingRoot: process.cwd(),
};
export default withWorkflow(config);
