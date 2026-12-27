const config = {
  devIndicators: false,
  serverExternalPackages: ["quickjs-emscripten"],
  experimental: { cpus: 1 },
  outputFileTracingRoot: process.cwd(),
};
export default config;
