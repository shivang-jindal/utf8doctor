import type { Analysis } from "./encoding.ts";
import {
  analyzeFile,
  decodeForFix,
  formatBytes,
  repairMojibake,
} from "./encoding.ts";
import { renderHtml } from "./html.ts";

export interface CliIO {
  readFile(path: string): Uint8Array;
  writeFile(path: string, data: Uint8Array): void;
  exists(path: string): boolean;
  stdout(text: string): void;
  stderr(text: string): void;
}

export interface ParsedArgs {
  file: string | null;
  json: boolean;
  html: string | null;
  detect: boolean;
  fix: boolean;
  force: boolean;
  help: boolean;
  version: boolean;
}

export const HELP = `utf8doctor - find out why text is garbled, and fix it safely

Usage:
  utf8doctor <file> [--fix] [--force] [--json | --html <report.html>]
  utf8doctor <file> --detect [--json]

Options:
  --detect   Print only the detected encoding and its confidence.
  --fix      Write a UTF-8 copy next to the input as <file>.fixed.
             The original file is never modified.
  --force    With --fix, overwrite an existing <file>.fixed.
  --json     Print a machine-readable report.
  --html <file>  Write a self-contained HTML report instead. Use - for stdout.
  -h, --help Show this help.
  -v, --version  Show the version.

What it detects:
  UTF-8 (with or without BOM), UTF-16 LE/BE, windows-1252, latin-1,
  binary files, mojibake (text decoded with the wrong charset) and
  invalid UTF-8 byte offsets with line and column.

Exit codes:
  0  clean UTF-8 text, or --fix completed
  1  problems found (without --fix), or the fix could not be written
  2  invalid usage, or the report could not be written
`;

export const VERSION = "0.1.0";

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    file: null,
    json: false,
    html: null,
    detect: false,
    fix: false,
    force: false,
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") parsed.json = true;
    else if (arg === "--html") {
      const value = argv[++i];
      if (!value) throw new UsageError("--html needs a file path (use - for stdout)");
      parsed.html = value;
    } else if (arg.startsWith("--html=")) {
      parsed.html = arg.slice("--html=".length);
      if (!parsed.html) throw new UsageError("--html needs a file path (use - for stdout)");
    } else if (arg === "--detect") parsed.detect = true;
    else if (arg === "--fix") parsed.fix = true;
    else if (arg === "--force") parsed.force = true;
    else if (arg === "-h" || arg === "--help") parsed.help = true;
    else if (arg === "-v" || arg === "--version") parsed.version = true;
    else if (arg.startsWith("-")) throw new UsageError(`unknown option: ${arg}`);
    else if (parsed.file === null) parsed.file = arg;
    else throw new UsageError(`only one file can be inspected at a time (got "${parsed.file}" and "${arg}")`);
  }
  if (parsed.force && !parsed.fix) throw new UsageError("--force only makes sense together with --fix");
  if (parsed.json && parsed.html !== null) throw new UsageError("--json and --html cannot be combined");
  if (parsed.detect && parsed.fix) throw new UsageError("--detect and --fix cannot be combined (detect only reports)");
  if (parsed.detect && parsed.html !== null) throw new UsageError("--detect and --html cannot be combined");
  return parsed;
}

export class UsageError extends Error {}

export interface FixResult {
  requested: boolean;
  written: string | null;
  error: string | null;
  convertedFrom: string | null;
  repairedMojibake: boolean;
  strippedBom: boolean;
}

export function planFix(
  analysis: Analysis,
  bytes: Uint8Array,
  target: string,
  targetExists: boolean,
  force: boolean,
): { result: FixResult; output: Uint8Array | null } {
  const result: FixResult = {
    requested: true,
    written: null,
    error: null,
    convertedFrom: null,
    repairedMojibake: false,
    strippedBom: false,
  };
  if (analysis.binary) {
    result.error = "refusing to convert a binary file";
    return { result, output: null };
  }
  if (targetExists && !force) {
    result.error = `${target} already exists; pass --force to overwrite it`;
    return { result, output: null };
  }
  const decoded = decodeForFix(bytes, analysis.encoding);
  if (decoded.text === null) {
    result.error = decoded.error;
    return { result, output: null };
  }
  let text = decoded.text;
  const repair = repairMojibake(text);
  if (repair.changed) {
    text = repair.text;
    result.repairedMojibake = true;
  }
  if (analysis.bom) result.strippedBom = true;
  if (analysis.encoding !== "utf-8") result.convertedFrom = analysis.encoding;
  const output = new TextEncoder().encode(text);
  const unchanged =
    analysis.encoding === "utf-8" &&
    !analysis.bom &&
    !result.repairedMojibake &&
    bytes.length === output.length &&
    bytes.every((b, i) => b === output[i]);
  if (unchanged) {
    result.error = null;
    result.written = null;
    return { result, output: null };
  }
  result.written = target;
  return { result, output };
}

function renderText(analysis: Analysis, fix: FixResult | null): string {
  const lines: string[] = [];
  lines.push(`utf8doctor: ${analysis.file}`);
  lines.push(`  size          ${formatBytes(analysis.byteLength)} (${analysis.byteLength} bytes)`);
  lines.push(
    `  encoding      ${analysis.encoding} (${analysis.confidence})${analysis.bom ? ", with BOM" : ", no BOM"}`,
  );
  lines.push(`  utf-8 valid   ${analysis.validUtf8 ? "yes" : "no"}`);
  if (analysis.binary) lines.push("  content       binary data, no text preview");
  if (analysis.problems.length > 0) {
    lines.push("  problems");
    for (const problem of analysis.problems) {
      lines.push(`    - [${problem.kind}] ${problem.message}`);
    }
  } else {
    lines.push("  problems      none");
  }
  if (analysis.mojibake.lines.length > 0) {
    lines.push("  mojibake lines");
    for (const hit of analysis.mojibake.lines) {
      lines.push(`    ${hit.line}: ${hit.text}  (${hit.markers.join(", ")})`);
    }
    if (!analysis.mojibake.repairable && analysis.mojibake.repairNote) {
      lines.push(`    note: ${analysis.mojibake.repairNote}`);
    }
  }
  if (analysis.invalidBytes.length > 0) {
    lines.push(`  invalid UTF-8 bytes (${analysis.invalidByteCount} total, showing ${analysis.invalidBytes.length})`);
    for (const bad of analysis.invalidBytes) {
      lines.push(
        `    offset ${bad.offset} (line ${bad.line}, col ${bad.column}): ${bad.reason} [${bad.bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ")}]`,
      );
    }
  }
  if (analysis.notes.length > 0) {
    lines.push("  notes");
    for (const note of analysis.notes) lines.push(`    - ${note}`);
  }
  if (fix) {
    if (fix.error) lines.push(`  fix           failed: ${fix.error}`);
    else if (fix.written) {
      const bits: string[] = ["utf-8"];
      if (fix.convertedFrom) bits.push(`converted from ${fix.convertedFrom}`);
      if (fix.repairedMojibake) bits.push("mojibake repaired");
      if (fix.strippedBom) bits.push("BOM stripped");
      lines.push(`  fix           wrote ${fix.written} (${bits.join(", ")})`);
    } else {
      lines.push("  fix           nothing to change; no file written");
    }
  }
  return lines.join("\n");
}

export async function main(argv: string[], io: CliIO): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`utf8doctor: ${error.message}\nTry --help for usage.`);
      return 2;
    }
    throw error;
  }
  if (args.help) {
    io.stdout(HELP);
    return 0;
  }
  if (args.version) {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (args.file === null) {
    io.stderr("utf8doctor: missing <file>\nTry --help for usage.");
    return 2;
  }

  let bytes: Uint8Array;
  try {
    bytes = io.readFile(args.file);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`utf8doctor: cannot read ${args.file}: ${message}`);
    return 1;
  }

  const analysis = analyzeFile(args.file, bytes);
  let fix: FixResult | null = null;
  if (args.fix) {
    const target = `${args.file}.fixed`;
    const targetExists = io.exists(target);
    const plan = planFix(analysis, bytes, target, targetExists, args.force);
    fix = plan.result;
    if (plan.output) {
      try {
        io.writeFile(target, plan.output);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        fix.error = `cannot write ${target}: ${message}`;
        fix.written = null;
      }
    }
  }

  if (args.html !== null) {
    const document = renderHtml(analysis, fix);
    if (args.html === "-") {
      io.stdout(document);
    } else {
      try {
        io.writeFile(args.html, new TextEncoder().encode(document));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        io.stderr(`utf8doctor: cannot write ${args.html}: ${message}`);
        return 2;
      }
      io.stdout(`utf8doctor: wrote ${args.html}\n`);
    }
  } else if (args.detect) {
    if (args.json) {
      io.stdout(`${JSON.stringify({ file: analysis.file, encoding: analysis.encoding, confidence: analysis.confidence }, null, 2)}\n`);
    } else {
      io.stdout(`${analysis.file}: ${analysis.encoding} (${analysis.confidence})\n`);
    }
  } else if (args.json) {
    io.stdout(`${JSON.stringify({ ...analysis, fix }, null, 2)}\n`);
  } else {
    io.stdout(`${renderText(analysis, fix)}\n`);
  }

  if (fix) return fix.error ? 1 : 0;
  return analysis.problems.length > 0 ? 1 : 0;
}
