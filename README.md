# utf8doctor

[![CI](https://github.com/shivang-jindal/utf8doctor/actions/workflows/ci.yml/badge.svg)](https://github.com/shivang-jindal/utf8doctor/actions/workflows/ci.yml)

A zero-dependency encoding doctor for Node 24. Point it at a file and it tells you why the text looks garbled: the real encoding, mojibake markers with line numbers, and every byte offset that is not valid UTF-8. With `--fix` it writes a clean UTF-8 copy next to the original.

No build step, no install step, no telemetry: the source is TypeScript that Node 24 runs directly.

## What it solves

"Ã©" instead of "é", "â€™" instead of an apostrophe, a stray "Â " before every space: bytes decoded with the wrong charset, sometimes twice. The usual fix is opening the file in an editor, guessing an encoding from a dropdown, and saving over the original. `utf8doctor` names the problem, shows the exact lines and offsets, and writes a converted copy without ever touching the input file.

## Before / after

Before - a file full of `cafÃ©` and a mangled apostrophe, no idea which encoding it really is:

```
$ utf8doctor notes.txt
utf8doctor: notes.txt
  size          1.4 KB (1436 bytes)
  encoding      windows-1252 (likely), no BOM
  utf-8 valid   no
  problems
    - [invalid-utf8] 37 bytes are not valid UTF-8
    - [mojibake] mojibake markers on 3 line(s): text was likely decoded with the wrong charset
...
```

After - the encoding is known and a clean copy is written next to it:

```
$ utf8doctor notes.txt --fix
...
  fix           wrote notes.txt.fixed (utf-8, converted from windows-1252)
```

The original is never modified; you review `notes.txt.fixed` and move it yourself.

## When to use it

- A text file shows `Ã©`, `â€™`, `Â ` or `ï»¿` and you want to know what happened.
- `JSON.parse` / a CSV import / a build fails on "invalid UTF-8" and you need the byte offsets.
- A file came from Windows, Excel, an old database dump or a copy-paste, and the encoding is unknown.
- You need a shareable report of the damage: `--html report.html`.
- You want the quick answer only: `--detect` prints just the encoding and confidence.

## Install

Requires Node.js 24 or newer.

```sh
git clone https://github.com/shivang-jindal/utf8doctor.git
cd utf8doctor
node src/cli.ts --help
```

Optionally make the command global:

```sh
npm link
utf8doctor --help
```

There are no runtime or development dependencies.

## Usage

```sh
utf8doctor <file> [--fix] [--force] [--json]
utf8doctor <file> --detect [--json]
```

Diagnose a file:

```sh
node src/cli.ts notes.txt
```

Just the encoding and confidence:

```sh
node src/cli.ts notes.txt --detect
# notes.txt: windows-1252 (likely)
```

Machine-readable report:

```sh
node src/cli.ts notes.txt --json
```

Write a converted copy as `notes.txt.fixed`:

```sh
node src/cli.ts notes.txt --fix
```

Overwrite an older `notes.txt.fixed`:

```sh
node src/cli.ts notes.txt --fix --force
```

Write a shareable HTML report (self-contained, no external assets):

```sh
node src/cli.ts notes.txt --html report.html
node src/cli.ts notes.txt --html -        # to stdout
```

### Options

| Option | Meaning |
| --- | --- |
| `--detect` | Print only the detected encoding and its confidence (`file: encoding (confidence)`). With `--json`: `{ file, encoding, confidence }`. |
| `--fix` | Write a UTF-8 copy to `<file>.fixed`. The original is never modified. |
| `--force` | With `--fix`, overwrite an existing `<file>.fixed`. |
| `--json` | Print JSON instead of text. |
| `--html <file>` | Write a standalone HTML report (problems, mojibake lines, invalid byte offsets, notes, fix result). `-` prints it to stdout. Cannot be combined with `--json`. |
| `-h`, `--help` | Show help. |
| `-v`, `--version` | Show the version. |

`--force` without `--fix` is a usage error, and so is `--detect` with `--fix`
or `--html`.

## What it detects

- **Encodings:** UTF-8 with and without BOM, UTF-16 LE/BE (with a BOM, or BOM-less by NUL-byte pattern), windows-1252, latin-1, and binary data.
- **Mojibake:** the classic double-decoding markers `Ã©`, `â€™`, `Â `, `ï»¿`, `ðŸ`, with the line number and a sample of each affected line.
- **Invalid UTF-8:** every offending byte offset with its line, column, offending bytes and a reason (invalid lead byte, invalid continuation, truncated sequence, surrogate, overlong form).
- **BOM:** reported as a problem because many tools treat it as content.

## What --fix does

1. Decodes the file strictly with the detected encoding. Invalid input is refused, never replaced with `U+FFFD`.
2. Repairs mojibake only when the whole text round-trips: every character maps back to a byte, those bytes are valid UTF-8, and the result has fewer marker lines. Mixed files are left alone and the reason is printed.
3. Strips a UTF-8 BOM.
4. Writes UTF-8 to `<file>.fixed`. Existing output is refused unless `--force`.

The input file is never written to. If nothing would change, no file is written.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Clean UTF-8 text, or `--fix` completed |
| `1` | Problems found (without `--fix`), or the fix could not be written |
| `2` | Invalid usage, or the report could not be written |

## Limits

- Detection is heuristic. windows-1252 and latin-1 are byte-identical above `0x9F`, so a file with only those bytes is reported as a latin-1 guess; `--fix` converts it to UTF-8 either way because the bytes decode identically.
- A file that is valid UTF-8 is reported as UTF-8 even if it was originally some other single-byte encoding that happens to produce valid UTF-8. That ambiguity is inherent.
- Mojibake repair is all-or-nothing per file. A file that mixes garbled and correctly encoded text is reported but not automatically repaired.
- BOM-less UTF-16 detection needs mostly ASCII-like text; ideographic UTF-16 without a BOM may be reported as binary.
- The tool has no interactive mode and no in-place editing. Use `--fix` and move the result yourself.
- Very large files are read into memory in one piece. This is a diagnostic tool for text files, not a log-streaming tool.

## Development

```sh
npm test
node src/cli.ts --help
```

The test suite uses `node:test` with an in-memory filesystem, so it needs no network and no temporary files. CI runs on Node 24.

## Layout

```
src/encoding.ts   detection, UTF-8 validation, mojibake detection and repair
src/html.ts       standalone HTML report
src/main.ts       argument parsing, report rendering, --fix planning, injectable IO
src/cli.ts        the executable entry point
test/             node:test suites for the pure core and the CLI
```

## License

MIT. See [LICENSE](LICENSE).
