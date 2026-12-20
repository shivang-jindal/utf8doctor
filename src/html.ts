import type { Analysis } from "./encoding.ts";
import { formatBytes } from "./encoding.ts";

/** Structural subset of main.ts's FixResult, so this module has no runtime cycle with the CLI. */
export interface HtmlFix {
  written: string | null;
  error: string | null;
  convertedFrom: string | null;
  repairedMojibake: boolean;
  strippedBom: boolean;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function hexBytes(bytes: number[]): string {
  return bytes.map((byte) => byte.toString(16).toUpperCase().padStart(2, "0")).join(" ");
}

function problemsSection(analysis: Analysis): string {
  if (analysis.problems.length === 0) return `<p class="good">No problems found.</p>`;
  const items = analysis.problems
    .map((problem) => `<li><span class="badge">${escapeHtml(problem.kind)}</span> ${escapeHtml(problem.message)}</li>`)
    .join("\n      ");
  return `<ul class="problems">\n      ${items}\n    </ul>`;
}

function mojibakeSection(analysis: Analysis): string {
  if (analysis.mojibake.lines.length === 0) return "";
  const rows = analysis.mojibake.lines
    .map(
      (hit) =>
        `<tr><td class="num">${hit.line}</td><td><code>${escapeHtml(hit.text)}</code></td><td>${escapeHtml(hit.markers.join(", "))}</td></tr>`,
    )
    .join("\n        ");
  const note =
    !analysis.mojibake.repairable && analysis.mojibake.repairNote
      ? `<p class="muted">${escapeHtml(analysis.mojibake.repairNote)}</p>`
      : "";
  return `<section>
    <h2>Mojibake lines</h2>
    <p class="muted">Text that reads like it was decoded with the wrong charset.</p>
    ${note}
    <table>
      <thead><tr><th>Line</th><th>Text</th><th>Markers</th></tr></thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  </section>`;
}

function invalidBytesSection(analysis: Analysis): string {
  if (analysis.invalidBytes.length === 0) return "";
  const rows = analysis.invalidBytes
    .map(
      (bad) =>
        `<tr><td class="num">${bad.offset}</td><td class="num">${bad.line}:${bad.column}</td><td>${escapeHtml(bad.reason)}</td><td><code>${hexBytes(bad.bytes)}</code></td></tr>`,
    )
    .join("\n        ");
  const more =
    analysis.invalidByteCount > analysis.invalidBytes.length
      ? `<p class="muted">Showing ${analysis.invalidBytes.length} of ${analysis.invalidByteCount} invalid offsets.</p>`
      : "";
  return `<section>
    <h2>Invalid UTF-8 bytes</h2>
    <p class="muted">${analysis.invalidByteCount} byte offset(s) are not valid UTF-8.</p>
    ${more}
    <table>
      <thead><tr><th>Offset</th><th>Line:col</th><th>Reason</th><th>Bytes</th></tr></thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
  </section>`;
}

function notesSection(analysis: Analysis): string {
  if (analysis.notes.length === 0) return "";
  return `<section>
    <h2>Notes</h2>
    <ul>${analysis.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("")}</ul>
  </section>`;
}

function fixSection(fix: HtmlFix | null): string {
  if (!fix) return "";
  let body: string;
  if (fix.error) {
    body = `<p class="bad">${escapeHtml(fix.error)}</p>`;
  } else if (fix.written) {
    const bits = ["utf-8"];
    if (fix.convertedFrom) bits.push(`converted from ${fix.convertedFrom}`);
    if (fix.repairedMojibake) bits.push("mojibake repaired");
    if (fix.strippedBom) bits.push("BOM stripped");
    body = `<p class="good">Wrote ${escapeHtml(fix.written)} (${escapeHtml(bits.join(", "))})</p>`;
  } else {
    body = `<p class="muted">Nothing to change; no file written.</p>`;
  }
  return `<section>
    <h2>Fix</h2>
    ${body}
  </section>`;
}

/** A self-contained HTML report: inline CSS, no external assets, all text escaped. */
export function renderHtml(analysis: Analysis, fix: HtmlFix | null): string {
  const title = `utf8doctor - ${analysis.file}`;
  const validClass = analysis.validUtf8 ? "good" : "bad";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #1c2024; --muted: #667085; --bg: #ffffff; --card: #f6f7f9; --line: #dfe3e8; --good: #127c45; --bad: #b42318; --accent: #4338ca; }
  @media (prefers-color-scheme: dark) { :root { --fg: #e6e8eb; --muted: #98a2b3; --bg: #14171a; --card: #1c2024; --line: #2c3238; --good: #4ade80; --bad: #f87171; --accent: #a5b4fc; } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 960px; margin: 0 auto; padding: 40px 24px 64px; }
  .eyebrow { margin: 0; color: var(--accent); font-weight: 600; letter-spacing: .08em; text-transform: uppercase; font-size: 12px; }
  h1 { margin: 4px 0 6px; font-size: 28px; word-break: break-all; }
  h2 { margin: 0 0 8px; font-size: 18px; }
  .sub, .muted { color: var(--muted); }
  .sub { margin: 0 0 24px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 0 0 28px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; }
  .card span { display: block; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .05em; }
  .card strong { display: block; margin-top: 4px; font-size: 17px; word-break: break-word; }
  section { margin: 0 0 28px; }
  .good { color: var(--good); }
  .bad { color: var(--bad); }
  ul { padding-left: 20px; }
  .problems { list-style: none; padding: 0; margin: 0; }
  .problems li { padding: 8px 0; border-bottom: 1px solid var(--line); }
  .badge { display: inline-block; background: var(--card); border: 1px solid var(--line); border-radius: 999px; padding: 1px 9px; margin-right: 6px; font-size: 12px; color: var(--muted); }
  table { width: 100%; border-collapse: collapse; background: var(--card); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); }
  tr:last-child td { border-bottom: 0; }
  td.num { font-variant-numeric: tabular-nums; white-space: nowrap; }
  code { font: 13px/1.4 ui-monospace, "Cascadia Code", Consolas, monospace; word-break: break-all; }
  footer { color: var(--muted); font-size: 12px; border-top: 1px solid var(--line); padding-top: 12px; }
</style>
</head>
<body>
<main>
  <header>
    <p class="eyebrow">utf8doctor</p>
    <h1>${escapeHtml(analysis.file)}</h1>
    <p class="sub">${formatBytes(analysis.byteLength)} (${analysis.byteLength} bytes)</p>
  </header>

  <div class="cards">
    <div class="card"><span>Encoding</span><strong>${escapeHtml(analysis.encoding)}</strong></div>
    <div class="card"><span>Confidence</span><strong>${escapeHtml(analysis.confidence)}</strong></div>
    <div class="card"><span>Byte order mark</span><strong>${analysis.bom ? "present" : "none"}</strong></div>
    <div class="card"><span>UTF-8 valid</span><strong class="${validClass}">${analysis.validUtf8 ? "yes" : "no"}</strong></div>
    <div class="card"><span>Content</span><strong>${analysis.binary ? "binary" : "text"}</strong></div>
  </div>

  <section>
    <h2>Problems</h2>
    ${problemsSection(analysis)}
  </section>

  ${mojibakeSection(analysis)}

  ${invalidBytesSection(analysis)}

  ${notesSection(analysis)}

  ${fixSection(fix)}

  <footer>Generated by utf8doctor. The input file was only read, never modified.</footer>
</main>
</body>
</html>
`;
}
