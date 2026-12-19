import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyzeFile,
  decodeForFix,
  detectEncoding,
  findMojibake,
  locateOffset,
  mojibakeScore,
  repairMojibake,
  splitLines,
  validateUtf8,
} from "../src/encoding.ts";

function bytes(...values: number[]): Uint8Array {
  return Uint8Array.from(values);
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function latin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

test("validateUtf8 accepts ASCII", () => {
  assert.deepEqual(validateUtf8(utf8("hello world")), { valid: true, errors: [] });
});

test("validateUtf8 accepts multi-byte sequences including emoji", () => {
  const result = validateUtf8(utf8("café 😀 日本語"));
  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
});

test("validateUtf8 reports the offset of an invalid continuation byte", () => {
  const result = validateUtf8(bytes(0x61, 0xc3, 0x28));
  assert.equal(result.valid, false);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0]!.offset, 1);
  assert.match(result.errors[0]!.reason, /continuation byte 0x28/);
});

test("validateUtf8 reports a truncated sequence at end of input", () => {
  const result = validateUtf8(bytes(0xc3));
  assert.equal(result.valid, false);
  assert.match(result.errors[0]!.reason, /truncated/);
});

test("validateUtf8 rejects UTF-8 encoded surrogates", () => {
  const result = validateUtf8(bytes(0xed, 0xa0, 0x80));
  assert.equal(result.valid, false);
});

test("validateUtf8 rejects overlong forms", () => {
  const result = validateUtf8(bytes(0xc0, 0xaf));
  assert.equal(result.valid, false);
});

test("detectEncoding recognizes plain UTF-8", () => {
  const guess = detectEncoding(utf8("hello"));
  assert.equal(guess.encoding, "utf-8");
  assert.equal(guess.confidence, "certain");
  assert.equal(guess.bom, false);
});

test("detectEncoding recognizes UTF-8 with BOM", () => {
  const guess = detectEncoding(bytes(0xef, 0xbb, 0xbf, 0x68, 0x69));
  assert.equal(guess.encoding, "utf-8-bom");
  assert.equal(guess.bom, true);
});

test("detectEncoding recognizes UTF-16 LE BOM", () => {
  const guess = detectEncoding(bytes(0xff, 0xfe, 0x68, 0x00));
  assert.equal(guess.encoding, "utf-16le");
  assert.equal(guess.bom, true);
});

test("detectEncoding recognizes UTF-16 BE BOM", () => {
  const guess = detectEncoding(bytes(0xfe, 0xff, 0x00, 0x68));
  assert.equal(guess.encoding, "utf-16be");
  assert.equal(guess.bom, true);
});

test("detectEncoding recognizes windows-1252 smart quotes", () => {
  const guess = detectEncoding(bytes(0x93, 0x68, 0x69, 0x94));
  assert.equal(guess.encoding, "windows-1252");
  assert.equal(guess.confidence, "likely");
});

test("detectEncoding falls back to latin-1 without 0x80-0x9F bytes", () => {
  const guess = detectEncoding(bytes(0x63, 0x61, 0x66, 0xe9));
  assert.equal(guess.encoding, "latin-1");
  assert.equal(guess.confidence, "guess");
});

test("detectEncoding recognizes BOM-less UTF-16 LE", () => {
  const guess = detectEncoding(bytes(0x68, 0x00, 0x65, 0x00, 0x6c, 0x00, 0x6c, 0x00));
  assert.equal(guess.encoding, "utf-16le");
  assert.equal(guess.bom, false);
});

test("detectEncoding treats NUL-heavy non-text as binary", () => {
  const guess = detectEncoding(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d));
  assert.equal(guess.encoding, "binary");
});

test("detectEncoding treats an empty file as UTF-8", () => {
  const guess = detectEncoding(bytes());
  assert.equal(guess.encoding, "utf-8");
  assert.equal(guess.validUtf8, true);
});

test("findMojibake reports line numbers and markers", () => {
  const hits = findMojibake("line one\ncafÃ©\nplain\nâ€™quote");
  assert.equal(hits.length, 2);
  assert.equal(hits[0]!.line, 2);
  assert.deepEqual(hits[0]!.markers, ["Ã©"]);
  assert.equal(hits[1]!.line, 4);
});

test("findMojibake recognizes the Windows-1252 quote sequence", () => {
  const hits = findMojibake("itâ€™s fine");
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0]!.markers, ["â€™"]);
});

test("findMojibake recognizes a mis-decoded non-breaking space", () => {
  const hits = findMojibake("helloÂ\u00a0world");
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.markers[0], "Â\u00a0");
});

test("findMojibake returns nothing for clean text", () => {
  assert.deepEqual(findMojibake("plain ascii and café and “quotes”"), []);
});

test("repairMojibake reverses a UTF-8-as-latin-1 mistake", () => {
  const result = repairMojibake("cafÃ©");
  assert.equal(result.changed, true);
  assert.equal(result.text, "café");
});

test("repairMojibake reverses a UTF-8-as-windows-1252 mistake", () => {
  const result = repairMojibake("itâ€™s");
  assert.equal(result.changed, true);
  assert.equal(result.text, "it’s");
});

test("repairMojibake refuses mixed content it cannot round-trip", () => {
  const result = repairMojibake("cafÃ© 😀");
  assert.equal(result.changed, false);
  assert.match(result.reason ?? "", /not representable/);
});

test("repairMojibake does nothing when there are no markers", () => {
  const result = repairMojibake("clean text");
  assert.equal(result.changed, false);
  assert.equal(result.text, "clean text");
});

test("mojibakeScore counts markers, not lines", () => {
  assert.equal(mojibakeScore("Ã© and Ã©"), 2);
  assert.equal(mojibakeScore("clean"), 0);
});

test("locateOffset maps a byte offset to a 1-based line and column", () => {
  const data = utf8("abc\ndef");
  assert.deepEqual(locateOffset(data, 0), { line: 1, column: 1 });
  assert.deepEqual(locateOffset(data, 5), { line: 2, column: 2 });
});

test("splitLines handles LF, CRLF and a trailing newline", () => {
  assert.deepEqual(splitLines("a\r\nb\nc\n"), ["a", "b", "c", ""]);
});

test("analyzeFile attaches line and column to invalid offsets", () => {
  const analysis = analyzeFile("bad.txt", Uint8Array.from([0x61, 0x0a, 0x62, 0xc3, 0x28]));
  assert.equal(analysis.validUtf8, false);
  assert.equal(analysis.invalidBytes[0]!.offset, 3);
  assert.equal(analysis.invalidBytes[0]!.line, 2);
  assert.equal(analysis.invalidBytes[0]!.column, 2);
});

test("analyzeFile flags non-UTF-8 encodings", () => {
  const analysis = analyzeFile("cp1252.txt", bytes(0x63, 0x61, 0x66, 0xe9));
  assert.equal(analysis.encoding, "latin-1");
  assert.ok(analysis.problems.some((p) => p.kind === "non-utf8-encoding"));
});

test("analyzeFile flags a UTF-8 BOM", () => {
  const analysis = analyzeFile("bom.txt", bytes(0xef, 0xbb, 0xbf, 0x68, 0x69));
  assert.equal(analysis.bom, true);
  assert.ok(analysis.problems.some((p) => p.kind === "bom"));
});

test("analyzeFile reports mojibake and repairability", () => {
  const analysis = analyzeFile("moji.txt", utf8("cafÃ©"));
  assert.equal(analysis.encoding, "utf-8");
  assert.ok(analysis.problems.some((p) => p.kind === "mojibake"));
  assert.equal(analysis.mojibake.repairable, true);
});

test("analyzeFile marks binary content", () => {
  const analysis = analyzeFile("img.png", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d));
  assert.equal(analysis.binary, true);
  assert.ok(analysis.problems.some((p) => p.kind === "binary"));
});

test("analyzeFile finds no problems in clean UTF-8", () => {
  const analysis = analyzeFile("ok.txt", utf8("hello, world\n"));
  assert.equal(analysis.problems.length, 0);
  assert.equal(analysis.validUtf8, true);
});

test("decodeForFix decodes UTF-16 BE from raw code units", () => {
  const result = decodeForFix(bytes(0x00, 0x68, 0x00, 0x69), "utf-16be");
  assert.equal(result.text, "hi");
  assert.equal(result.error, null);
});

test("decodeForFix refuses binary input", () => {
  const result = decodeForFix(bytes(0x00, 0x01), "binary");
  assert.equal(result.text, null);
  assert.match(result.error ?? "", /binary/);
});

test("decodeForFix rejects invalid UTF-8 instead of replacing bytes", () => {
  const result = decodeForFix(bytes(0xc3, 0x28), "utf-8");
  assert.equal(result.text, null);
  assert.notEqual(result.error, null);
});

test("decodeForFix converts windows-1252", () => {
  const result = decodeForFix(bytes(0x93, 0x68, 0x69, 0x94), "windows-1252");
  assert.equal(result.text, "“hi”");
});

test("latin1 helper keeps bytes one-to-one for fixtures", () => {
  assert.deepEqual(Array.from(latin1("café")), [0x63, 0x61, 0x66, 0xe9]);
});
