export const finQaOperations = [
  "add",
  "subtract",
  "multiply",
  "divide",
  "exp",
  "greater",
  "table_max",
  "table_min",
  "table_sum",
  "table_average"
] as const;

export type FinQaOperation = (typeof finQaOperations)[number];

export interface FinQaProgramStep {
  readonly operation: FinQaOperation;
  readonly arguments: readonly [string, string];
}

export type FinQaProgramResult = number | "yes" | "no";

export type FinQaTable = readonly (readonly string[])[];

const finQaOperationSet = new Set<string>(finQaOperations);
const referencePattern = /^#(\d+)$/u;
const decimalPattern = /^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:[eE][+-]?\d+)?$/u;
const resultPrecision = 5;
const resultScale = 10n ** BigInt(resultPrecision);
const resultScaleNumber = Number(resultScale);

export function parseFinQaProgram(program: string): readonly FinQaProgramStep[] {
  const steps: FinQaProgramStep[] = [];
  let cursor = 0;

  cursor = skipWhitespace(program, cursor);
  if (cursor === program.length) {
    throw new Error("FinQA program must contain at least one step");
  }

  while (cursor < program.length) {
    const operationStart = cursor;
    while (cursor < program.length && isIdentifierCharacter(program[cursor])) {
      cursor += 1;
    }

    const operationText = program.slice(operationStart, cursor);
    if (!finQaOperationSet.has(operationText)) {
      throw new Error(
        operationText.length === 0
          ? `Expected a FinQA operation at offset ${operationStart.toString()}`
          : `Unsupported FinQA operation "${operationText}"`
      );
    }

    cursor = skipWhitespace(program, cursor);
    cursor = expectCharacter(program, cursor, "(", operationText);
    const firstArgument = readArgument(program, cursor, ",", operationText);
    cursor = firstArgument.nextCursor;
    const secondArgument = readArgument(program, cursor, ")", operationText);
    cursor = secondArgument.nextCursor;

    const step = {
      operation: operationText as FinQaOperation,
      arguments: [firstArgument.value, secondArgument.value]
    } satisfies FinQaProgramStep;
    validateStep(step, steps.length);
    steps.push(step);

    cursor = skipWhitespace(program, cursor);
    if (cursor === program.length) {
      break;
    }

    cursor = expectCharacter(program, cursor, ",", operationText);
    cursor = skipWhitespace(program, cursor);
    if (cursor === program.length) {
      throw new Error("FinQA program cannot end with a step separator");
    }
  }

  return steps;
}

export function serializeFinQaProgram(
  steps: readonly FinQaProgramStep[]
): string {
  if (steps.length === 0) {
    throw new Error("FinQA program must contain at least one step");
  }

  return steps
    .map((step, index) => {
      validateStep(step, index);
      return `${step.operation}(${step.arguments[0]}, ${step.arguments[1]})`;
    })
    .join(", ");
}

export function executeFinQaProgram(
  program: string | readonly FinQaProgramStep[],
  table: FinQaTable
): FinQaProgramResult {
  const steps =
    typeof program === "string" ? parseFinQaProgram(program) : validateSteps(program);
  const results = new Map<number, FinQaProgramResult>();
  const tableRows = indexTableRows(table);
  let finalResult: FinQaProgramResult | undefined;

  for (const [stepIndex, step] of steps.entries()) {
    const [leftArgument, rightArgument] = step.arguments;

    switch (step.operation) {
      case "add":
      case "subtract":
      case "multiply":
      case "divide":
      case "exp": {
        const left = resolveNumericArgument(leftArgument, results, stepIndex);
        const right = resolveNumericArgument(rightArgument, results, stepIndex);
        finalResult = executeArithmetic(step.operation, left, right, stepIndex);
        break;
      }
      case "greater": {
        const left = resolveNumericArgument(leftArgument, results, stepIndex);
        const right = resolveNumericArgument(rightArgument, results, stepIndex);
        finalResult = left > right ? "yes" : "no";
        break;
      }
      case "table_max":
      case "table_min":
      case "table_sum":
      case "table_average": {
        const values = numericTableRow(leftArgument, tableRows, stepIndex);
        finalResult = executeTableOperation(step.operation, values, stepIndex);
        break;
      }
    }

    results.set(stepIndex, finalResult);
  }

  if (finalResult === undefined) {
    throw new Error("FinQA program must contain at least one step");
  }

  return typeof finalResult === "number"
    ? roundFinQaResult(finalResult)
    : finalResult;
}

export function finQaResultsEqual(left: unknown, right: unknown): boolean {
  if (typeof left === "number" || typeof right === "number") {
    return (
      typeof left === "number" &&
      typeof right === "number" &&
      Number.isFinite(left) &&
      Number.isFinite(right) &&
      left === right
    );
  }

  return (
    (left === "yes" || left === "no") &&
    (right === "yes" || right === "no") &&
    left === right
  );
}

export function finQaSourceArguments(
  program: string | readonly FinQaProgramStep[]
): readonly string[] {
  const steps =
    typeof program === "string" ? parseFinQaProgram(program) : validateSteps(program);
  const sourceArguments: string[] = [];

  for (const step of steps) {
    for (const [argumentIndex, argument] of step.arguments.entries()) {
      if (referencePattern.test(argument) || argument.startsWith("const_")) {
        continue;
      }

      if (
        step.operation.startsWith("table_") &&
        argumentIndex === 1 &&
        argument === "none"
      ) {
        continue;
      }

      sourceArguments.push(argument);
    }
  }

  return sourceArguments;
}

function validateSteps(
  steps: readonly FinQaProgramStep[]
): readonly FinQaProgramStep[] {
  if (steps.length === 0) {
    throw new Error("FinQA program must contain at least one step");
  }

  for (const [index, step] of steps.entries()) {
    validateStep(step, index);
  }

  return steps;
}

function validateStep(step: FinQaProgramStep, index: number): void {
  if (!finQaOperationSet.has(step.operation)) {
    throw new Error(
      `Unsupported FinQA operation "${step.operation}" at step ${index.toString()}`
    );
  }

  for (const [argumentIndex, argument] of step.arguments.entries()) {
    if (argument.trim().length === 0) {
      throw new Error(
        `FinQA step ${index.toString()} argument ${argumentIndex.toString()} cannot be empty`
      );
    }

    if (/[()]/u.test(argument) || /,\s/u.test(argument)) {
      throw new Error(
        `FinQA step ${index.toString()} argument ${argumentIndex.toString()} contains a reserved delimiter`
      );
    }
  }
}

function readArgument(
  program: string,
  cursor: number,
  terminator: "," | ")",
  operation: string
): { readonly value: string; readonly nextCursor: number } {
  const argumentStart = cursor;

  while (
    cursor < program.length &&
    !isArgumentTerminator(program, cursor, terminator)
  ) {
    const character = program[cursor];
    if (character === "(" || character === ")") {
      throw new Error(
        `Unexpected "${character}" in argument for FinQA operation "${operation}"`
      );
    }
    cursor += 1;
  }

  if (cursor === program.length) {
    throw new Error(
      `Unterminated FinQA operation "${operation}"; expected "${terminator}"`
    );
  }

  const value = program.slice(argumentStart, cursor).trim();
  if (value.length === 0) {
    throw new Error(`FinQA operation "${operation}" contains an empty argument`);
  }

  return {
    value,
    nextCursor: cursor + 1
  };
}

function isArgumentTerminator(
  program: string,
  cursor: number,
  terminator: "," | ")"
): boolean {
  if (program[cursor] !== terminator) {
    return false;
  }

  if (terminator === ")") {
    return true;
  }

  if (cursor + 1 < program.length && /\s/u.test(program[cursor + 1] ?? "")) {
    return true;
  }

  const closingParenthesis = program.indexOf(")", cursor + 1);
  const nextComma = program.indexOf(",", cursor + 1);

  return (
    closingParenthesis !== -1 &&
    (nextComma === -1 || nextComma > closingParenthesis)
  );
}

function expectCharacter(
  program: string,
  cursor: number,
  expected: "(" | ",",
  operation: string
): number {
  if (program[cursor] !== expected) {
    throw new Error(
      `Expected "${expected}" after FinQA operation "${operation}" at offset ${cursor.toString()}`
    );
  }

  return cursor + 1;
}

function skipWhitespace(value: string, cursor: number): number {
  while (cursor < value.length && /\s/u.test(value[cursor] ?? "")) {
    cursor += 1;
  }
  return cursor;
}

function isIdentifierCharacter(character: string | undefined): boolean {
  return character !== undefined && /[A-Za-z0-9_]/u.test(character);
}

function resolveNumericArgument(
  argument: string,
  results: ReadonlyMap<number, FinQaProgramResult>,
  stepIndex: number
): number {
  const reference = referencePattern.exec(argument);
  if (reference !== null) {
    const referencedStepText = reference[1];
    if (referencedStepText === undefined) {
      throw new Error(
        `Invalid FinQA reference "${argument}" at step ${stepIndex.toString()}`
      );
    }

    const referencedStep = Number.parseInt(referencedStepText, 10);
    const referencedResult = results.get(referencedStep);
    if (referencedResult === undefined) {
      throw new Error(
        `FinQA step ${stepIndex.toString()} references unavailable result ${argument}`
      );
    }
    if (typeof referencedResult !== "number") {
      throw new Error(
        `FinQA step ${stepIndex.toString()} cannot use non-numeric result ${argument}`
      );
    }
    return referencedResult;
  }

  return parseFinQaNumber(
    argument,
    `argument "${argument}" at step ${stepIndex.toString()}`
  );
}

function parseFinQaNumber(value: string, context: string): number {
  const withoutCommas = value.replaceAll(",", "");
  const directNumber = parseDecimal(withoutCommas);
  if (directNumber !== undefined) {
    return directNumber;
  }

  if (withoutCommas.includes("%")) {
    const percentage = parseDecimal(withoutCommas.replaceAll("%", ""));
    if (percentage !== undefined) {
      return percentage / 100;
    }
  } else if (withoutCommas.startsWith("const_")) {
    const constantText = withoutCommas.slice("const_".length);
    const normalizedConstant = constantText === "m1" ? "-1" : constantText;
    const constant = parseDecimal(normalizedConstant);
    if (constant !== undefined) {
      return constant;
    }
  }

  throw new Error(`Unable to parse FinQA numeric ${context}`);
}

function parseDecimal(value: string): number | undefined {
  if (!decimalPattern.test(value)) {
    return undefined;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function executeArithmetic(
  operation: "add" | "subtract" | "multiply" | "divide" | "exp",
  left: number,
  right: number,
  stepIndex: number
): number {
  let result: number;

  switch (operation) {
    case "add":
      result = left + right;
      break;
    case "subtract":
      result = left - right;
      break;
    case "multiply":
      result = left * right;
      break;
    case "divide":
      if (right === 0) {
        throw new Error(`FinQA division by zero at step ${stepIndex.toString()}`);
      }
      result = left / right;
      break;
    case "exp":
      result = left ** right;
      break;
  }

  if (!Number.isFinite(result)) {
    throw new Error(
      `FinQA ${operation} produced a non-finite result at step ${stepIndex.toString()}`
    );
  }

  return result;
}

function indexTableRows(
  table: FinQaTable
): ReadonlyMap<string, readonly string[]> {
  const rows = new Map<string, readonly string[]>();

  for (const [rowIndex, row] of table.entries()) {
    const rowLabel = row[0];
    if (rowLabel === undefined) {
      throw new Error(
        `FinQA table row ${rowIndex.toString()} does not contain a label`
      );
    }
    rows.set(rowLabel, row.slice(1));
  }

  return rows;
}

function numericTableRow(
  rowLabel: string,
  tableRows: ReadonlyMap<string, readonly string[]>,
  stepIndex: number
): readonly number[] {
  const row = tableRows.get(rowLabel);
  if (row === undefined) {
    throw new Error(
      `FinQA table row "${rowLabel}" was not found at step ${stepIndex.toString()}`
    );
  }
  if (row.length === 0) {
    throw new Error(`FinQA table row "${rowLabel}" contains no values`);
  }

  return row.map((cell, cellIndex) => {
    // The reference evaluator removes currency symbols and treats text after
    // the first "(" as a display duplicate or footnote.
    const numericPrefix = cell.replaceAll("$", "").trim().split("(", 1)[0]?.trim();
    const columnNumber = (cellIndex + 1).toString();
    if (numericPrefix === undefined || numericPrefix.length === 0) {
      throw new Error(
        `Unable to parse FinQA table value "${cell}" at row "${rowLabel}", column ${columnNumber}`
      );
    }
    return parseFinQaNumber(
      numericPrefix,
      `table value "${cell}" at row "${rowLabel}", column ${columnNumber}`
    );
  });
}

function executeTableOperation(
  operation: "table_max" | "table_min" | "table_sum" | "table_average",
  values: readonly number[],
  stepIndex: number
): number {
  let result: number;

  switch (operation) {
    case "table_max":
      result = Math.max(...values);
      break;
    case "table_min":
      result = Math.min(...values);
      break;
    case "table_sum":
      result = values.reduce((sum, value) => sum + value, 0);
      break;
    case "table_average":
      result = values.reduce((sum, value) => sum + value, 0) / values.length;
      break;
  }

  if (!Number.isFinite(result)) {
    throw new Error(
      `FinQA ${operation} produced a non-finite result at step ${stepIndex.toString()}`
    );
  }

  return result;
}

function roundFinQaResult(value: number): number {
  if (value === 0) {
    return 0;
  }

  const absoluteValue = Math.abs(value);
  if (absoluteValue > Number.MAX_VALUE / resultScaleNumber) {
    return value;
  }

  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, absoluteValue, false);
  const highBits = view.getUint32(0, false);
  const lowBits = view.getUint32(4, false);
  const exponentBits = (highBits >>> 20) & 0x7ff;
  const fraction =
    (BigInt(highBits & 0x000f_ffff) << 32n) | BigInt(lowBits);
  const significand =
    exponentBits === 0 ? fraction : (1n << 52n) | fraction;
  const binaryExponent =
    exponentBits === 0
      ? 1 - 1023 - 52
      : exponentBits - 1023 - 52;

  let numerator = significand * resultScale;
  let denominator = 1n;
  if (binaryExponent >= 0) {
    numerator <<= BigInt(binaryExponent);
  } else {
    denominator <<= BigInt(-binaryExponent);
  }

  let roundedInteger = numerator / denominator;
  const remainder = numerator % denominator;
  const doubledRemainder = remainder * 2n;
  if (
    doubledRemainder > denominator ||
    (doubledRemainder === denominator && roundedInteger % 2n !== 0n)
  ) {
    roundedInteger += 1n;
  }

  const rounded = Number(roundedInteger) / resultScaleNumber;
  return value < 0 ? -rounded : rounded;
}
