import { test } from "node:test";
import assert from "node:assert/strict";
import { main } from "../src/main.ts";
import type { CliIO } from "../src/main.ts";

interface FakeIO {
  io: CliIO;
  writes: Array<{ path: string; data: Uint8Array }>;
  out: string[];
  err: string[];
}

function fakeIO(files: Record<string, Uint8Array>): FakeIO {
  const writes: Array<{ path: string; data: Uint8Array }> = [];
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIO = {
    readFile: (path) => {
      const data = files[path];
      if (!data) throw new Error(`ENOENT: no such file, open '${path}'`);
      return data;
    },
    writeFile: (path, data) => {
      writes.push({ path, data });
      files[path] = data;
    },
    exists: (path) => path in files,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  };
  return { io, writes, out, err };
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

test("cli --detect prints only the encoding and confidence", async () => {
  const { io, out } = fakeIO({ "a.txt": utf8("hello") });
  assert.equal(await main(["a.txt", "--detect"], io), 0);
  assert.equal(out.join(""), "a.txt: utf-8 (certain)\n");
});

test("cli --detect names a windows-1252 guess", async () => {
  const { io, out } = fakeIO({ "a.txt": Uint8Array.from([0x93, 0x68, 0x69, 0x94]) });
  assert.equal(await main(["a.txt", "--detect"], io), 1);
  assert.match(out.join(""), /a\.txt: windows-1252 \(likely\)/);
});

test("cli --detect --json prints only the detection", async () => {
  const { io, out } = fakeIO({ "a.txt": utf8("hello") });
  assert.equal(await main(["a.txt", "--detect", "--json"], io), 0);
  assert.deepEqual(JSON.parse(out.join("")), { file: "a.txt", encoding: "utf-8", confidence: "certain" });
});

test("cli rejects --detect with --fix or --html", async () => {
  const { io, err } = fakeIO({ "a.txt": utf8("hi") });
  assert.equal(await main(["a.txt", "--detect", "--fix"], io), 2);
  assert.match(err.join(""), /--detect and --fix/);
  assert.equal(await main(["a.txt", "--detect", "--html", "r.html"], io), 2);
  assert.match(err.join(""), /--detect and --html/);
});

test("cli --help mentions --detect", async () => {
  const { io, out } = fakeIO({});
  await main(["--help"], io);
  assert.match(out.join(""), /--detect/);
});

test("cli prints a text report with encoding details", async () => {
  const { io, out } = fakeIO({ "a.txt": utf8("hello") });
  const code = await main(["a.txt"], io);
  assert.equal(code, 0);
  assert.match(out.join(""), /encoding {2,}utf-8/);
  assert.match(out.join(""), /utf-8 valid {2,}yes/);
});

test("cli --json returns a structured report", async () => {
  const { io, out } = fakeIO({ "a.txt": utf8("cafÃ©") });
  const code = await main(["a.txt", "--json"], io);
  assert.equal(code, 1);
  const report = JSON.parse(out.join(""));
  assert.equal(report.file, "a.txt");
  assert.equal(report.encoding, "utf-8");
  assert.equal(report.mojibake.repairable, true);
  assert.equal(report.fix, null);
});

test("cli exit code is 0 for clean text", async () => {
  const { io } = fakeIO({ "a.txt": utf8("clean\n") });
  assert.equal(await main(["a.txt"], io), 0);
});

test("cli exit code is 1 for invalid UTF-8", async () => {
  const { io } = fakeIO({ "a.txt": Uint8Array.from([0x61, 0xc3, 0x28]) });
  assert.equal(await main(["a.txt"], io), 1);
});

test("cli exit code is 2 when the file argument is missing", async () => {
  const { io, err } = fakeIO({});
  assert.equal(await main([], io), 2);
  assert.match(err.join(""), /missing <file>/);
});

test("cli exit code is 2 for an unknown option", async () => {
  const { io, err } = fakeIO({});
  assert.equal(await main(["--nope"], io), 2);
  assert.match(err.join(""), /unknown option/);
});

test("cli exit code is 2 for --force without --fix", async () => {
  const { io } = fakeIO({ "a.txt": utf8("hi") });
  assert.equal(await main(["a.txt", "--force"], io), 2);
});

test("cli reports a read error with exit code 1", async () => {
  const { io, err } = fakeIO({});
  assert.equal(await main(["missing.txt"], io), 1);
  assert.match(err.join(""), /cannot read missing\.txt/);
});

test("cli --help prints usage and exits 0", async () => {
  const { io, out } = fakeIO({});
  assert.equal(await main(["--help"], io), 0);
  assert.match(out.join(""), /Usage:\n {2}utf8doctor/);
});

test("cli --version prints the version", async () => {
  const { io, out } = fakeIO({});
  assert.equal(await main(["--version"], io), 0);
  assert.equal(out.join("").trim(), "0.1.0");
});

test("cli --fix writes <file>.fixed and leaves the original alone", async () => {
  const original = utf8("cafÃ©");
  const { io, writes, out } = fakeIO({ "a.txt": original });
  const code = await main(["a.txt", "--fix"], io);
  assert.equal(code, 0);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.path, "a.txt.fixed");
  assert.equal(new TextDecoder().decode(writes[0]!.data), "café");
  assert.match(out.join(""), /wrote a\.txt\.fixed/);
});

test("cli --fix converts a windows-1252 file to UTF-8", async () => {
  const { io, writes } = fakeIO({ "a.txt": Uint8Array.from([0x93, 0x68, 0x69, 0x94]) });
  const code = await main(["a.txt", "--fix"], io);
  assert.equal(code, 0);
  assert.equal(new TextDecoder().decode(writes[0]!.data), "“hi”");
});

test("cli --fix refuses to overwrite an existing .fixed without --force", async () => {
  const { io, writes, out } = fakeIO({
    "a.txt": utf8("cafÃ©"),
    "a.txt.fixed": utf8("old"),
  });
  const code = await main(["a.txt", "--fix"], io);
  assert.equal(code, 1);
  assert.equal(writes.length, 0);
  assert.match(out.join(""), /already exists; pass --force/);
});

test("cli --fix --force overwrites an existing .fixed", async () => {
  const { io, writes } = fakeIO({
    "a.txt": utf8("cafÃ©"),
    "a.txt.fixed": utf8("old"),
  });
  const code = await main(["a.txt", "--fix", "--force"], io);
  assert.equal(code, 0);
  assert.equal(writes.length, 1);
  assert.equal(new TextDecoder().decode(writes[0]!.data), "café");
});

test("cli --fix writes nothing when the file is already clean UTF-8", async () => {
  const { io, writes, out } = fakeIO({ "a.txt": utf8("clean") });
  const code = await main(["a.txt", "--fix"], io);
  assert.equal(code, 0);
  assert.equal(writes.length, 0);
  assert.match(out.join(""), /nothing to change/);
});

test("cli --fix strips a UTF-8 BOM", async () => {
  const { io, writes } = fakeIO({
    "a.txt": Uint8Array.from([0xef, 0xbb, 0xbf, 0x68, 0x69]),
  });
  const code = await main(["a.txt", "--fix"], io);
  assert.equal(code, 0);
  assert.deepEqual(Array.from(writes[0]!.data), [0x68, 0x69]);
});

test("cli --fix refuses binary files", async () => {
  const { io, writes, out } = fakeIO({
    "img.png": Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
  });
  const code = await main(["img.png", "--fix"], io);
  assert.equal(code, 1);
  assert.equal(writes.length, 0);
  assert.match(out.join(""), /refusing to convert a binary file/);
});

test("cli --json includes the fix result", async () => {
  const { io, out } = fakeIO({ "a.txt": utf8("cafÃ©") });
  await main(["a.txt", "--fix", "--json"], io);
  const report = JSON.parse(out.join(""));
  assert.equal(report.fix.written, "a.txt.fixed");
  assert.equal(report.fix.repairedMojibake, true);
});

test("cli rejects two positional files", async () => {
  const { io, err } = fakeIO({ "a.txt": utf8("a"), "b.txt": utf8("b") });
  assert.equal(await main(["a.txt", "b.txt"], io), 2);
  assert.match(err.join(""), /only one file/);
});

test("cli --html writes a self-contained report and keeps the exit code", async () => {
  const { io, writes, out } = fakeIO({ "a.txt": utf8("cafÃ©") });
  const code = await main(["a.txt", "--html", "report.html"], io);
  assert.equal(code, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.path, "report.html");
  const html = new TextDecoder().decode(writes[0]!.data);
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /a\.txt/);
  assert.match(html, /utf-8/);
  assert.match(html, /Mojibake lines/);
  assert.match(html, /<style>/);
  assert.ok(!html.includes("<link"));
  assert.match(out.join(""), /wrote report\.html/);
});

test("cli --html - prints the report to stdout", async () => {
  const { io, out } = fakeIO({ "a.txt": utf8("clean") });
  assert.equal(await main(["a.txt", "--html", "-"], io), 0);
  assert.match(out.join(""), /<!doctype html>/i);
  assert.match(out.join(""), /No problems found/);
});

test("cli --html escapes text taken from the file", async () => {
  const { io, writes } = fakeIO({ "a.txt": utf8("cafÃ© <script>alert(1)</script>") });
  await main(["a.txt", "--html", "r.html"], io);
  const html = new TextDecoder().decode(writes[0]!.data);
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test("cli --html includes the fix result", async () => {
  const { io, writes } = fakeIO({ "a.txt": utf8("cafÃ©") });
  await main(["a.txt", "--fix", "--html", "r.html"], io);
  const report = writes.find((write) => write.path === "r.html");
  assert.ok(report);
  const html = new TextDecoder().decode(report.data);
  assert.match(html, /<h2>Fix<\/h2>/);
  assert.match(html, /a\.txt\.fixed/);
});

test("cli rejects --json and --html together", async () => {
  const { io, err } = fakeIO({ "a.txt": utf8("a") });
  assert.equal(await main(["a.txt", "--json", "--html", "r.html"], io), 2);
  assert.match(err.join(""), /cannot be combined/);
});

test("cli rejects --html without a path", async () => {
  const { io, err } = fakeIO({});
  assert.equal(await main(["a.txt", "--html"], io), 2);
  assert.match(err.join(""), /--html needs a file path/);
});

test("cli exits 2 when the HTML report cannot be written", async () => {
  const fake = fakeIO({ "a.txt": utf8("hi") });
  const io: CliIO = {
    ...fake.io,
    writeFile: () => {
      throw new Error("disk full");
    },
  };
  assert.equal(await main(["a.txt", "--html", "r.html"], io), 2);
  assert.match(fake.err.join(""), /cannot write r\.html: disk full/);
});
