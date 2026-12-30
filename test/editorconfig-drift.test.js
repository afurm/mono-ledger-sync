import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const script = path.join(root, "scripts", "check-editorconfig.mjs");

function check(cwd) {
  return spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
}

test("src, test and docs follow the repository .editorconfig", () => {
  const result = check(root);
  assert.equal(result.status, 0, result.stderr);
});

test("reports drift by file and rule, respecting later extension overrides", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "editorconfig-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const child of ["src/nested", "test", "docs"]) {
    mkdirSync(path.join(dir, child), { recursive: true });
  }
  const write = (file, data) => writeFileSync(path.join(dir, file), data);
  write(
    ".editorconfig",
    `root = true
[*]
charset = utf-8
indent_style = space
indent_size = 2
end_of_line = lf
insert_final_newline = true
trim_trailing_whitespace = true
[*.{js,ts}]
max_line_length = 12
[*.md]
trim_trailing_whitespace = false
`,
  );
  write("src/nested/a.ts", "\tlet n = 1; \r\n   n += 12345;");
  write("test/b.js", Buffer.from([0xff, 0x0a]));
  write("docs/c.md", "A long heading  \n");
  write("docs/d.md", "missing newline");

  const result = check(dir);
  assert.equal(result.status, 1, result.stderr);
  for (const rule of [
    "indent_style",
    "indent_size",
    "end_of_line",
    "trim_trailing_whitespace",
    "max_line_length",
  ]) {
    assert.match(result.stderr, new RegExp(`src/nested/a\\.ts.*${rule}`));
  }
  assert.match(result.stderr, /test\/b\.js.*charset/);
  assert.match(result.stderr, /docs\/d\.md.*insert_final_newline/);
  assert.doesNotMatch(result.stderr, /docs\/c\.md/);

  write("src/nested/a.ts", "const a = `\n   SQL`;\n");
  write("test/b.js", "/**\n * Example\n */\n");
  write("docs/d.md", "1. List\n   continued\n");
  write("src/all.css", "@layer base {\n  * {}\n}\n");
  const clean = check(dir);
  assert.equal(clean.status, 0, clean.stderr);
});
