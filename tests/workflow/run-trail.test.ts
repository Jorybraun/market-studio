import { expect, it } from "vitest";
import {
  changePart,
  companyPart,
  recordedPart,
} from "../../app/components/graph-studio/run-trail";

it("switching parent passes discards the previous company's entire child selection", () => {
  const old = [
    { node: "segment", run: "item:west" },
    { node: "refresh", run: "pass:1" },
    { node: "companies", run: "item:GB:11" },
    { node: "attempt", run: "pass:3" },
  ];
  const next = changePart(old, 1, "pass:2");
  expect(next).toEqual([
    old[0],
    { node: "refresh", run: "pass:2" },
    { node: "companies" },
    { node: "attempt" },
  ]);
  const options = ["item:GB:12", "item:GB:13"];
  expect(recordedPart(options, next[2].run, false)).toBe("item:GB:12");
  expect(recordedPart(options, old[2].run, false)).toBe("item:GB:12");
  expect(recordedPart(["pass:1", "pass:2"], "pass:3", true)).toBe("pass:2");
});

it.each(["company", "outreach"])(
  "a %s drill-in shows only its selected account and closes on missing items",
  (type) => {
    const key = recordedPart(["item:GB:11", "item:GB:12"], "item:GB:12", false);
    expect(companyPart(undefined, type, key)).toBe("GB:12");
    expect(companyPart("GB:12", "text", "item:field")).toBe("GB:12");
    expect(companyPart("GB:12", type, recordedPart([], key, false))).toBeNull();
    expect(companyPart("GB:12", type, "item:")).toBeNull();
  },
);
