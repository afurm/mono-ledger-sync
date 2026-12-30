#!/usr/bin/env node
// Check text files against the root .editorconfig without rewriting them.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const sections = [];
for (const raw of readFileSync(".editorconfig", "utf8").split(/\r?\n/)) {
  const line = raw.trim();
  if (!line || /^[#;]/.test(line)) continue;
  if (line.startsWith("[") && line.endsWith("]")) {
    sections.push({ pattern: line.slice(1, -1), rules: {} });
  } else if (sections.length) {
    const [key, value] = line.toLowerCase().split(/\s*[=:]\s*/, 2);
    if (value)
      sections.at(-1).rules[key] = value === "unset" ? undefined : value;
  }
}

// A glob without a slash applies to the basename at any depth.
function matches(pattern, file) {
  const name = pattern.includes("/") ? file : path.posix.basename(file);
  const glob = pattern
    .replace(/^\//, "")
    .replace(/[.+^$()|[\]\\]/g, "\\$&")
    .replaceAll("?", "[^/]")
    .replace(
      /\{([^{}]+)\}/g,
      (_, choices) => `(?:${choices.replaceAll(",", "|")})`,
    )
    .replace(/\*\*\/|\*\*|\*/g, (star) =>
      star === "**/" ? "(?:.*/)?" : star === "**" ? ".*" : "[^/]*",
    );
  return new RegExp(`^${glob}$`).test(name);
}

// Alignment inside a multiline string (e.g. embedded SQL) is data, not code indentation.
function templateLines(file, text) {
  const lines = new Set();
  if (!/\.[jt]sx?$/.test(file) || !text.includes("`")) return lines;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const line = (pos) => source.getLineAndCharacterOfPosition(pos).line;
  function visit(node) {
    if (ts.isTemplateLiteralToken(node)) {
      const last = line(node.end);
      for (let i = line(node.getStart(source)) + 1; i <= last; i++)
        lines.add(i);
    } else ts.forEachChild(node, visit);
  }
  visit(source);
  return lines;
}

function violations(file, bytes, rules) {
  const errors = new Set();
  const encoding = rules.charset ?? "utf-8";
  let text;
  try {
    text = new TextDecoder(encoding === "utf-8-bom" ? "utf-8" : encoding, {
      fatal: true,
    }).decode(bytes);
  } catch {
    return ["charset"];
  }
  const bom = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]));
  if (rules.charset && bom !== (encoding === "utf-8-bom"))
    errors.add("charset");

  const eol = { lf: "\n", crlf: "\r\n", cr: "\r" }[rules.end_of_line];
  const endings = text.match(/\r\n?|\n/g) ?? [];
  if (eol && endings.some((ending) => ending !== eol))
    errors.add("end_of_line");
  if (
    text &&
    rules.insert_final_newline &&
    /[\r\n]$/.test(text) !== (rules.insert_final_newline === "true")
  ) {
    errors.add("insert_final_newline");
  }

  const literals = templateLines(file, text);
  const size = Number(rules.indent_size);
  const limit = Number(rules.max_line_length);
  let listIndent = 0;
  let inComment = false;
  for (const [i, line] of text.split(/\r\n?|\n/).entries()) {
    if (rules.trim_trailing_whitespace === "true" && /[ \t]$/.test(line)) {
      errors.add("trim_trailing_whitespace");
    }
    if (limit > 0 && [...line].length > limit) errors.add("max_line_length");
    if (!line.trim() || literals.has(i)) continue;
    const indent = line.match(/^[ \t]*/)[0];
    if (rules.indent_style === "tab" && indent.includes(" "))
      errors.add("indent_style");
    if (rules.indent_style !== "space") continue;
    if (indent.includes("\t")) errors.add("indent_style");

    // Markdown list continuations align with the text after the marker.
    if (indent.length < listIndent) listIndent = 0;
    const marker =
      file.endsWith(".md") && line.match(/^\s*(?:\d+[.)]|[-+*]) +/);
    const commentPad = inComment && /^ +\*/.test(line) ? 1 : 0;
    if (size > 0 && (indent.length - listIndent - commentPad) % size !== 0) {
      errors.add("indent_size");
    }
    if (/^\s*\/\*/.test(line)) inComment = true;
    if (line.includes("*/")) inComment = false;
    if (marker) listIndent = marker[0].length;
  }
  return errors;
}

function check(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) check(file);
    if (!entry.isFile()) continue;
    const rules = {};
    for (const section of sections) {
      if (matches(section.pattern, file)) Object.assign(rules, section.rules);
    }
    const bytes = readFileSync(file);
    if (bytes.includes(0) && !rules.charset?.startsWith("utf-16")) continue;
    const errors = [...violations(file, bytes, rules)];
    if (errors.length) {
      process.stderr.write(`${file}: ${errors.join(", ")}\n`);
      process.exitCode = 1;
    }
  }
}

for (const dir of ["src", "test", "docs"]) check(dir);
