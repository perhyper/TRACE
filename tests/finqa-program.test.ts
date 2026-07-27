import { describe, expect, it } from "vitest";

import {
  executeFinQaProgram,
  finQaResultsEqual,
  finQaSourceArguments,
  parseFinQaProgram,
  serializeFinQaProgram
} from "../src/benchmark/finqa/program.js";

describe("FinQA program parsing", () => {
  it("accepts compact argument separators", () => {
    expect(parseFinQaProgram("add(1,2)")).toEqual([
      {
        operation: "add",
        arguments: ["1", "2"]
      }
    ]);
  });

  it("parses and serializes multi-step programs", () => {
    const program =
      "subtract(193.5, const_100), divide(#0, const_100)";
    const steps = parseFinQaProgram(program);

    expect(steps).toEqual([
      {
        operation: "subtract",
        arguments: ["193.5", "const_100"]
      },
      {
        operation: "divide",
        arguments: ["#0", "const_100"]
      }
    ]);
    expect(serializeFinQaProgram(steps)).toBe(program);
  });

  it("returns source operands in order while excluding references and constants", () => {
    const program =
      "table_average(operating margin, none), subtract(21.0%, #0)";

    expect(finQaSourceArguments(program)).toEqual([
      "operating margin",
      "21.0%"
    ]);
    expect(finQaSourceArguments("divide(100, 100)")).toEqual(["100", "100"]);
  });

  it("rejects malformed or unsupported programs explicitly", () => {
    expect(() => parseFinQaProgram("")).toThrow(
      "FinQA program must contain at least one step"
    );
    expect(() => parseFinQaProgram("median(1, 2)")).toThrow(
      'Unsupported FinQA operation "median"'
    );
    expect(() => parseFinQaProgram("add(1, 2),")).toThrow(
      "FinQA program cannot end with a step separator"
    );
    expect(() => parseFinQaProgram("add(1)")).toThrow(
      'Unexpected ")" in argument'
    );
  });
});

describe("FinQA program execution", () => {
  it("executes arithmetic, constants, percentages, references, and comparisons", () => {
    expect(
      executeFinQaProgram(
        "subtract(193.5, const_100), divide(#0, const_100)",
        []
      )
    ).toBe(0.935);
    expect(executeFinQaProgram("multiply(21.0%, const_100)", [])).toBe(21);
    expect(executeFinQaProgram("add(1,000, 2)", [])).toBe(1002);
    expect(executeFinQaProgram("add(const_m1, const_1)", [])).toBe(0);
    expect(executeFinQaProgram("exp(2, 3)", [])).toBe(8);
    expect(executeFinQaProgram("divide(31.5, 19.2)", [])).toBe(1.64062);
    expect(executeFinQaProgram("greater(3, 2)", [])).toBe("yes");
    expect(executeFinQaProgram("greater(2, 3)", [])).toBe("no");
  });

  it("executes table operations with FinQA currency, comma, percent, and parenthesis normalization", () => {
    const table = [
      ["metric", "2021", "2022", "2023"],
      [
        "operating margin",
        "$ 21.0% ( 21.0 % )",
        "19.8% ( 19.8 % )",
        "19.6% ( 19.6 % )"
      ],
      ["cash", "$ 1,200 ( 1,200 )", "$ -300 ( 300 )", "$ 100"]
    ] as const;

    expect(
      executeFinQaProgram("table_average(operating margin, none)", table)
    ).toBe(0.20133);
    expect(executeFinQaProgram("table_sum(cash, none)", table)).toBe(1000);
    expect(executeFinQaProgram("table_max(cash, none)", table)).toBe(1200);
    expect(executeFinQaProgram("table_min(cash, none)", table)).toBe(-300);
  });

  it("compares only valid, evaluator-shaped results", () => {
    expect(finQaResultsEqual(0.935, 0.935)).toBe(true);
    expect(finQaResultsEqual(0, -0)).toBe(true);
    expect(finQaResultsEqual("yes", "yes")).toBe(true);
    expect(finQaResultsEqual("yes", "no")).toBe(false);
    expect(finQaResultsEqual(1, "1")).toBe(false);
    expect(finQaResultsEqual(Number.NaN, Number.NaN)).toBe(false);
  });

  it("raises explicit errors for invalid execution state", () => {
    expect(() => executeFinQaProgram("divide(1, 0)", [])).toThrow(
      "FinQA division by zero"
    );
    expect(() => executeFinQaProgram("add(#0, 1)", [])).toThrow(
      "references unavailable result #0"
    );
    expect(() =>
      executeFinQaProgram("table_sum(missing row, none)", [
        ["other row", "1"]
      ])
    ).toThrow('FinQA table row "missing row" was not found');
    expect(() =>
      executeFinQaProgram("table_sum(bad row, none)", [
        ["bad row", "not-a-number"]
      ])
    ).toThrow("Unable to parse FinQA numeric table value");
  });
});
