#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { main } from "./main.ts";
import type { CliIO } from "./main.ts";

const io: CliIO = {
  readFile: (path) => readFileSync(path),
  writeFile: (path, data) => writeFileSync(path, data),
  exists: (path) => existsSync(path),
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

process.stdout.on("error", (error) => {
  if ((error as NodeJS.ErrnoException).code === "EPIPE") process.exit(0);
  throw error;
});

process.exitCode = await main(process.argv.slice(2), io);
