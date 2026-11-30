import { describe, expect, it } from "vitest";
import ts from "typescript";
import { jsonToTypeScript } from "../src/json-to-ts.js";

// Type-check generated output with the real compiler
function compileErrors(code: string): string[] {
  const file = "generated.ts";
  const host = ts.createCompilerHost({});
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (f, lang, ...rest) =>
    f === file ? ts.createSourceFile(f, code, lang) : original(f, lang, ...rest);
  const program = ts.createProgram([file], { noEmit: true, strict: true, types: [], lib: ["lib.es5.d.ts"] }, host);
  return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

describe("jsonToTypeScript (json_to_interface tool)", () => {
  it("converts a flat JSON object into a TypeScript interface", () => {
    const input = { name: "Ada", age: 37 };
    const output = jsonToTypeScript(input, "User");

    expect(output).toContain("interface User {");
    expect(output).toContain('name: "Ada"');
    expect(output).toContain("age: number");
  });

  it("infers literal types for short, identifier-like strings", () => {
    const input = { status: "active" };
    const output = jsonToTypeScript(input, "Response");

    expect(output).toContain('status: "active"');
  });

  it("keeps long and multi-line strings as plain string types", () => {
    const longString = "x".repeat(100);
    const multiLine = "line one\nline two";
    const output = jsonToTypeScript(
      { long: longString, multi: multiLine },
      "Text",
    );

    expect(output).toContain("long: string");
    expect(output).toContain("multi: string");
  });

  it("infers nested objects as recursive interfaces", () => {
    const input = { user: { id: 1, tags: ["a", "b"] } };
    const output = jsonToTypeScript(input, "Root");

    expect(output).toContain("interface Root_User {");
    expect(output).toContain("id: number");
    expect(output).toContain('tags: ("a" | "b")[]');
    expect(output).not.toContain("type Root =");
  });

  it("treats null fields as optional", () => {
    const input = { maybe: null };
    const output = jsonToTypeScript(input, "Nullable");

    expect(output).toContain("maybe?: null");
  });

  it("handles empty objects and arrays", () => {
    expect(jsonToTypeScript({}, "Empty")).toContain("type Empty = Record<string, never>");
    expect(jsonToTypeScript([], "EmptyArr")).toContain("type EmptyArr = unknown[]");
  });

  it("returns an error-safe type for primitive JSON values", () => {
    expect(jsonToTypeScript(42, "Num")).toContain("type Num = number");
    expect(jsonToTypeScript(true, "Bool")).toContain("type Bool = boolean");
  });

  it("emits code that compiles", () => {
    const samples = [
      { name: "Ada", nested: { deep: { x: [1, 2] } }, list: [{ a: 1 }, { b: "x" }] },
      [{ id: 1 }, { id: 2, extra: true }],
      { "my-key": { "2nd": 1 }, my_key: { other: "y" } },
      42,
      {},
    ];
    // One program for all samples: the compiler is slow to start
    const output = samples.map((sample, i) => jsonToTypeScript(sample, `Root${i}`)).join("\n");
    expect(compileErrors(output), output).toEqual([]);
  }, 20_000);

  it("merges array items of different shapes into one interface with optional keys", () => {
    const output = jsonToTypeScript({ items: [{ a: 1 }, { b: "x" }, { a: 2, b: "y" }] }, "Root");

    expect(output.match(/interface Root_Items /g)).toHaveLength(1);
    expect(output).toContain("a?: number;");
    expect(output).toContain('b?: "x" | "y";');
  });

  it("marks a key required when every array item has it", () => {
    const output = jsonToTypeScript([{ id: 1 }, { id: 2, extra: true }], "Rows");

    expect(output).toContain("id: number;");
    expect(output).toContain("extra?: boolean;");
    expect(output).toContain("type Rows = Rows_Item[];");
  });

  it("turns non-identifier keys into valid type names", () => {
    const output = jsonToTypeScript({ "my-key": { v: 1 } }, "Root");

    expect(output).toContain('"my-key": Root_MyKey;');
    expect(output).toContain("interface Root_MyKey {");
  });
});
