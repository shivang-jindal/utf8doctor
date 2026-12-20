/**
 * Encoding detection, UTF-8 validation, mojibake detection and safe repair.
 *
 * Everything in this module is pure: it takes bytes and returns results.
 * File system access lives in main.ts so tests can run without touching disk.
 */

export type EncodingName =
  | "utf-8"
  | "utf-8-bom"
  | "utf-16le"
  | "utf-16be"
  | "windows-1252"
  | "latin-1"
  | "binary";

export type Confidence = "certain" | "likely" | "guess";

export interface InvalidByte {
  offset: number;
  bytes: number[];
  reason: string;
}

export interface Utf8Validation {
  valid: boolean;
  errors: InvalidByte[];
}

export interface EncodingGuess {
  encoding: EncodingName;
  confidence: Confidence;
  bom: boolean;
  validUtf8: boolean;
  notes: string[];
}

export interface LocatedInvalidByte extends InvalidByte {
  line: number;
  column: number;
}

export interface MojibakeLine {
  line: number;
  text: string;
  markers: string[];
}

export type ProblemKind =
  | "invalid-utf8"
  | "mojibake"
  | "non-utf8-encoding"
  | "binary"
  | "bom";

export interface Problem {
  kind: ProblemKind;
  message: string;
}

export interface Analysis {
  file: string;
  encoding: EncodingName;
  confidence: Confidence;
  bom: boolean;
  validUtf8: boolean;
  binary: boolean;
  byteLength: number;
  problems: Problem[];
  notes: string[];
  invalidByteCount: number;
  invalidBytes: LocatedInvalidByte[];
  mojibake: {
    score: number;
    lines: MojibakeLine[];
    repairable: boolean;
    repairNote: string | null;
  };
}

const MAX_INVALID_OFFSETS = 50;
const MAX_MOJIBAKE_LINES = 20;
const SAMPLE_WIDTH = 160;

/** Human-readable byte count: "512 B", "1.5 KB", ... */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/** Code points that windows-1252 defines in 0x80-0x9F, mapped to their byte. */
const CP1252_SPECIALS = new Map<number, number>([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84],
  [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88],
  [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c],
  [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93],
  [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b],
  [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
]);

function hex(byte: number): string {
  return byte.toString(16).toUpperCase().padStart(2, "0");
}

/**
 * Strict UTF-8 validation that reports every bad byte offset instead of
 * stopping at the first error. Rejects overlong forms, surrogates and
 * code points above U+10FFFF.
 */
export function validateUtf8(bytes: Uint8Array): Utf8Validation {
  const errors: InvalidByte[] = [];
  let i = 0;
  while (i < bytes.length) {
    const lead = bytes[i]!;
    if (lead < 0x80) {
      i += 1;
      continue;
    }
    let need: number;
    let firstMin = 0x80;
    let firstMax = 0xbf;
    if (lead >= 0xc2 && lead <= 0xdf) {
      need = 1;
    } else if (lead === 0xe0) {
      need = 2;
      firstMin = 0xa0;
    } else if (lead >= 0xe1 && lead <= 0xec) {
      need = 2;
    } else if (lead === 0xed) {
      need = 2;
      firstMax = 0x9f;
    } else if (lead >= 0xee && lead <= 0xef) {
      need = 2;
    } else if (lead === 0xf0) {
      need = 3;
      firstMin = 0x90;
    } else if (lead >= 0xf1 && lead <= 0xf3) {
      need = 3;
    } else if (lead === 0xf4) {
      need = 3;
      firstMax = 0x8f;
    } else {
      errors.push({
        offset: i,
        bytes: [lead],
        reason: `invalid UTF-8 lead byte 0x${hex(lead)}`,
      });
      i += 1;
      continue;
    }

    let ok = true;
    for (let k = 1; k <= need; k++) {
      const next = bytes[i + k];
      const min = k === 1 ? firstMin : 0x80;
      const max = k === 1 ? firstMax : 0xbf;
      if (next === undefined) {
        errors.push({
          offset: i,
          bytes: Array.from(bytes.slice(i, i + k)),
          reason: "truncated UTF-8 sequence at end of input",
        });
        ok = false;
        i = bytes.length;
        break;
      }
      if (next < min || next > max) {
        errors.push({
          offset: i,
          bytes: Array.from(bytes.slice(i, i + k + 1)),
          reason: `invalid UTF-8 continuation byte 0x${hex(next)} after lead 0x${hex(lead)}`,
        });
        ok = false;
        i += k;
        break;
      }
    }
    if (ok) i += need + 1;
  }
  return { valid: errors.length === 0, errors };
}

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

function countNulParity(bytes: Uint8Array): { even: number; odd: number; pairs: number } {
  let even = 0;
  let odd = 0;
  const pairs = Math.floor(bytes.length / 2);
  for (let p = 0; p < pairs; p++) {
    if (bytes[p * 2] === 0) even += 1;
    if (bytes[p * 2 + 1] === 0) odd += 1;
  }
  return { even, odd, pairs };
}

function plausibleUtf16(bytes: Uint8Array, littleEndian: boolean): boolean {
  let printable = 0;
  let total = 0;
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const unit = littleEndian
      ? bytes[i]! | (bytes[i + 1]! << 8)
      : (bytes[i]! << 8) | bytes[i + 1]!;
    total += 1;
    if (unit === 9 || unit === 10 || unit === 13) printable += 1;
    else if (unit >= 0x20 && unit !== 0xfeff && unit !== 0xfffd) printable += 1;
  }
  return total > 0 && printable / total >= 0.85;
}

/**
 * Heuristic for BOM-less UTF-16: ASCII-heavy text puts a NUL in the high
 * byte of every code unit, so one parity is full of NULs. The candidate must
 * also decode to mostly printable code units.
 */
function guessUtf16WithoutBom(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  if (bytes.length < 4 || bytes.length % 2 !== 0) return null;
  const { even, odd, pairs } = countNulParity(bytes);
  if (pairs === 0) return null;
  if (odd / pairs > 0.4 && even / pairs < 0.1 && plausibleUtf16(bytes, true)) return "utf-16le";
  if (even / pairs > 0.4 && odd / pairs < 0.1 && plausibleUtf16(bytes, false)) return "utf-16be";
  return null;
}

function hasNul(bytes: Uint8Array): boolean {
  for (const b of bytes) if (b === 0) return true;
  return false;
}

function countCp1252Specific(bytes: Uint8Array): number {
  let count = 0;
  for (const b of bytes) {
    if (b >= 0x80 && b <= 0x9f && b !== 0x81 && b !== 0x8d && b !== 0x8f && b !== 0x90 && b !== 0x9d) {
      count += 1;
    }
  }
  return count;
}

export function detectEncoding(bytes: Uint8Array): EncodingGuess {
  const notes: string[] = [];
  if (bytes.length === 0) {
    return {
      encoding: "utf-8",
      confidence: "certain",
      bom: false,
      validUtf8: true,
      notes: ["empty file"],
    };
  }
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) {
    const body = bytes.subarray(3);
    const validation = validateUtf8(body);
    return {
      encoding: "utf-8-bom",
      confidence: "certain",
      bom: true,
      validUtf8: validation.valid,
      notes: ["UTF-8 byte order mark (EF BB BF)"],
    };
  }
  if (startsWith(bytes, [0xff, 0xfe])) {
    return {
      encoding: "utf-16le",
      confidence: "certain",
      bom: true,
      validUtf8: false,
      notes: ["UTF-16 LE byte order mark (FF FE)"],
    };
  }
  if (startsWith(bytes, [0xfe, 0xff])) {
    return {
      encoding: "utf-16be",
      confidence: "certain",
      bom: true,
      validUtf8: false,
      notes: ["UTF-16 BE byte order mark (FE FF)"],
    };
  }

  const validation = validateUtf8(bytes);
  if (validation.valid) {
    const utf16 = hasNul(bytes) ? guessUtf16WithoutBom(bytes) : null;
    if (utf16) {
      notes.push("NUL bytes alternate with text bytes, which looks like BOM-less UTF-16");
      return {
        encoding: utf16,
        confidence: "likely",
        bom: false,
        validUtf8: true,
        notes,
      };
    }
    return {
      encoding: "utf-8",
      confidence: "certain",
      bom: false,
      validUtf8: true,
      notes,
    };
  }

  const utf16 = hasNul(bytes) ? guessUtf16WithoutBom(bytes) : null;
  if (utf16) {
    notes.push("NUL bytes alternate with text bytes, which looks like BOM-less UTF-16");
    return {
      encoding: utf16,
      confidence: "likely",
      bom: false,
      validUtf8: false,
      notes,
    };
  }

  if (hasNul(bytes)) {
    notes.push("contains NUL bytes and is not UTF-16");
    return {
      encoding: "binary",
      confidence: "likely",
      bom: false,
      validUtf8: false,
      notes,
    };
  }

  const cp1252 = countCp1252Specific(bytes);
  if (cp1252 > 0) {
    notes.push("has bytes in 0x80-0x9F that are printable in windows-1252 but control characters in latin-1");
    return {
      encoding: "windows-1252",
      confidence: "likely",
      bom: false,
      validUtf8: false,
      notes,
    };
  }

  notes.push("windows-1252 and latin-1 agree on every byte above 0x9F, so this is the best guess");
  return {
    encoding: "latin-1",
    confidence: "guess",
    bom: false,
    validUtf8: false,
    notes,
  };
}

/** 1-based line and column for a byte offset, counting LF line breaks. */
export function locateOffset(bytes: Uint8Array, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  const end = Math.min(offset, bytes.length);
  for (let i = 0; i < end; i++) {
    if (bytes[i] === 0x0a) {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

export function splitLines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      let end = i;
      if (end > start && text[end - 1] === "\r") end -= 1;
      lines.push(text.slice(start, end));
      start = i + 1;
    }
  }
  if (start <= text.length) {
    const last = text.slice(start).replace(/\r$/, "");
    lines.push(last);
  }
  return lines;
}

function markersInLine(line: string): string[] {
  const found: string[] = [];
  const push = (marker: string): void => {
    found.push(marker);
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    const next = line[i + 1];
    if (next === undefined) continue;
    const nextCode = next.charCodeAt(0);
    if (ch === "Ã" && nextCode >= 0x80 && nextCode <= 0xbf) {
      push(`Ã${next}`);
    } else if (ch === "Â" && nextCode >= 0x80 && nextCode <= 0xbf) {
      push(`Â${next}`);
    } else if (ch === "â" && next === "€") {
      const third = line[i + 2];
      push(third === undefined ? "â€" : `â€${third}`);
    } else if (ch === "ï" && line.startsWith("ï»¿", i)) {
      push("ï»¿");
    } else if (ch === "ð" && next === "Ÿ") {
      push("ðŸ");
    }
  }
  return found;
}

/** Every line that contains a typical double-encoding marker. */
export function findMojibake(text: string): MojibakeLine[] {
  const lines = splitLines(text);
  const hits: MojibakeLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const markers = markersInLine(line);
    if (markers.length > 0) {
      hits.push({
        line: i + 1,
        text: line.length > SAMPLE_WIDTH ? `${line.slice(0, SAMPLE_WIDTH)}...` : line,
        markers: [...new Set(markers)],
      });
    }
  }
  return hits;
}

export function mojibakeScore(text: string): number {
  let score = 0;
  for (const line of splitLines(text)) score += markersInLine(line).length;
  return score;
}

/**
 * Reverse a UTF-8-read-as-windows-1252/latin-1 mistake.
 *
 * Only applies when the whole text round-trips: every character must map back
 * to a byte, those bytes must be valid UTF-8, and the result must have fewer
 * mojibake markers. Mixed files are refused rather than half-repaired.
 */
export function repairMojibake(text: string): { text: string; changed: boolean; reason: string | null } {
  const before = mojibakeScore(text);
  if (before === 0) return { text, changed: false, reason: "no mojibake markers" };
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    let byte: number | null = null;
    if (code <= 0xff) byte = code;
    else byte = CP1252_SPECIALS.get(code) ?? null;
    if (byte === null) {
      return {
        text,
        changed: false,
        reason: `cannot repair automatically: U+${code.toString(16).toUpperCase().padStart(4, "0")} is not representable in windows-1252 (mixed content?)`,
      };
    }
    bytes.push(byte);
  }
  const decoded = decodeUtf8Strict(Uint8Array.from(bytes));
  if (decoded === null) {
    return { text, changed: false, reason: "cannot repair automatically: the bytes do not form valid UTF-8" };
  }
  const after = mojibakeScore(decoded);
  if (after >= before) {
    return { text, changed: false, reason: "cannot repair automatically: re-decoding does not reduce mojibake" };
  }
  return { text: decoded, changed: true, reason: null };
}

export function decodeUtf8Strict(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Best-effort text for display and line samples. Never throws. */
export function decodeForDisplay(bytes: Uint8Array, encoding: EncodingName): string {
  switch (encoding) {
    case "utf-8":
      return new TextDecoder("utf-8").decode(bytes);
    case "utf-8-bom":
      return stripBom(new TextDecoder("utf-8").decode(bytes.subarray(3)));
    case "utf-16le":
      return stripBom(new TextDecoder("utf-16le").decode(bytes));
    case "utf-16be":
      return decodeUtf16Be(bytes);
    case "windows-1252":
      return new TextDecoder("windows-1252").decode(bytes);
    case "latin-1":
      return decodeLatin1(bytes);
    case "binary":
      return "";
  }
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += String.fromCharCode(b);
  return out;
}

function decodeUtf16Be(bytes: Uint8Array): string {
  let out = "";
  const end = bytes.length - (bytes.length % 2);
  for (let i = 0; i < end; i += 2) {
    out += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
  }
  return stripBom(out);
}

/**
 * Strict text decoding for --fix. Returns null with a reason instead of
 * silently replacing bytes.
 */
export function decodeForFix(
  bytes: Uint8Array,
  encoding: EncodingName,
): { text: string | null; error: string | null } {
  try {
    switch (encoding) {
      case "utf-8":
        return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), error: null };
      case "utf-8-bom":
        return {
          text: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(3)),
          error: null,
        };
      case "utf-16le":
        return { text: stripBom(new TextDecoder("utf-16le", { fatal: true }).decode(bytes)), error: null };
      case "utf-16be": {
        if (bytes.length % 2 !== 0) {
          return { text: null, error: "UTF-16 BE input has an odd number of bytes" };
        }
        return { text: decodeUtf16Be(bytes), error: null };
      }
      case "windows-1252":
        return { text: new TextDecoder("windows-1252").decode(bytes), error: null };
      case "latin-1":
        return { text: decodeLatin1(bytes), error: null };
      case "binary":
        return { text: null, error: "refusing to convert a binary file" };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { text: null, error: `cannot decode as ${encoding}: ${message}` };
  }
}

export function analyzeFile(file: string, bytes: Uint8Array): Analysis {
  const guess = detectEncoding(bytes);
  const problems: Problem[] = [];
  const notes = [...guess.notes];
  const invalidBytes: LocatedInvalidByte[] = [];
  let invalidByteCount = 0;

  if (guess.encoding === "binary") {
    problems.push({ kind: "binary", message: "file contains NUL bytes and is not UTF-16; treated as binary" });
  } else if (guess.encoding === "utf-16le" || guess.encoding === "utf-16be") {
    problems.push({
      kind: "non-utf8-encoding",
      message: `file is ${guess.encoding.toUpperCase()}; convert it to UTF-8 for portable text`,
    });
  } else if (guess.encoding === "windows-1252" || guess.encoding === "latin-1") {
    problems.push({
      kind: "non-utf8-encoding",
      message: `bytes are not valid UTF-8; best match is ${guess.encoding}`,
    });
    const validation = validateUtf8(bytes);
    invalidByteCount = validation.errors.length;
    for (const error of validation.errors.slice(0, MAX_INVALID_OFFSETS)) {
      invalidBytes.push({ ...error, ...locateOffset(bytes, error.offset) });
    }
  } else {
    const validation = validateUtf8(bytes);
    invalidByteCount = validation.errors.length;
    for (const error of validation.errors.slice(0, MAX_INVALID_OFFSETS)) {
      invalidBytes.push({ ...error, ...locateOffset(bytes, error.offset) });
    }
    if (!validation.valid) {
      problems.push({
        kind: "invalid-utf8",
        message: `${invalidByteCount} byte offset(s) are not valid UTF-8`,
      });
    }
    if (guess.encoding === "utf-8-bom") {
      problems.push({ kind: "bom", message: "UTF-8 BOM present; many tools treat it as content" });
    }
  }

  const text = decodeForDisplay(bytes, guess.encoding);
  const mojibakeLines = findMojibake(text).slice(0, MAX_MOJIBAKE_LINES);
  const score = mojibakeScore(text);
  if (score > 0 && guess.encoding !== "binary") {
    problems.push({
      kind: "mojibake",
      message: `mojibake markers on ${findMojibake(text).length} line(s): text was likely decoded with the wrong charset`,
    });
  }
  const repair = repairMojibake(text);

  return {
    file,
    encoding: guess.encoding,
    confidence: guess.confidence,
    bom: guess.bom,
    validUtf8: guess.validUtf8,
    binary: guess.encoding === "binary",
    byteLength: bytes.length,
    problems,
    notes,
    invalidByteCount,
    invalidBytes,
    mojibake: {
      score,
      lines: mojibakeLines,
      repairable: repair.changed,
      repairNote: repair.reason,
    },
  };
}
