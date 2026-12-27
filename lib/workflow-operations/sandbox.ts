import { getQuickJS } from "quickjs-emscripten";

const limits = { runMs: 250, memoryBytes: 16_000_000, stackBytes: 512_000 };

// Runs operator code in a separate JavaScript engine. It has no network, files,
// environment or modules. A fixed clock and no randomness keep replays identical.
export async function sandbox(
  code: string,
  asOf: string,
  parameter = "company",
) {
  const engine = await getQuickJS();
  return (input: unknown): unknown => {
    const runtime = engine.newRuntime();
    runtime.setMemoryLimit(limits.memoryBytes);
    runtime.setMaxStackSize(limits.stackBytes);
    const deadline = Date.now() + limits.runMs;
    runtime.setInterruptHandler(() => Date.now() > deadline);
    const vm = runtime.newContext();
    try {
      const source = `(() => {
        const now = ${JSON.stringify(asOf)};
        const RealDate = Date;
        // Not a subclass: that would expose the real clock as its prototype.
        const FixedDate = function Date(...args) {
          return new.target
            ? Reflect.construct(RealDate, args.length ? args : [now], new.target)
            : new RealDate(now).toString();
        };
        FixedDate.prototype = RealDate.prototype;
        FixedDate.prototype.constructor = FixedDate;
        FixedDate.now = () => RealDate.parse(now);
        FixedDate.parse = RealDate.parse;
        FixedDate.UTC = RealDate.UTC;
        globalThis.Date = FixedDate;
        delete Math.random;
        const input = JSON.parse(${JSON.stringify(JSON.stringify(input))});
        const run = new Function(${JSON.stringify(parameter)}, ${JSON.stringify(code)});
        const result = run(input);
        return JSON.stringify(result === undefined ? null : result);
      })()`;
      const result = vm.evalCode(source, "custom-function.js");
      if (result.error) {
        const problem = vm.dump(result.error);
        result.error.dispose();
        const text =
          problem && typeof problem === "object" && "message" in problem
            ? String(problem.message)
            : String(problem);
        throw Error(
          text === "interrupted"
            ? "The code took too long"
            : text.slice(0, 300),
        );
      }
      const value = vm.dump(result.value);
      result.value.dispose();
      return typeof value === "string" ? JSON.parse(value) : null;
    } finally {
      vm.dispose();
      runtime.dispose();
    }
  };
}
