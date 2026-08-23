#!/usr/bin/env node
/**
 * Regenerates `src/api/schema.ts` from the backend's own OpenAPI document.
 *
 * `--check` regenerates into memory and fails if the committed file differs.
 * Without that, "generated" quietly decays into "hand-edited once", which is
 * the whole failure mode the two-layer split exists to prevent: the DTO is
 * what the server actually sends, and `src/types.ts` is what the app believes.
 *
 * The schema is exported by importing the FastAPI app, so this needs Python
 * and the repo root on the path — no server has to be running.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import openapiTS, { astToString } from "openapi-typescript";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const target = resolve(here, "../src/api/schema.ts");

const BANNER = `/**
 * Generated from the backend's OpenAPI document. Do not edit by hand.
 *
 * Regenerate with \`npm run api:generate\`; \`npm run api:check\` fails when this
 * file and the backend disagree.
 *
 * This is the transport layer — the shape the server actually sends. The
 * domain model the app is written against is \`src/types.ts\`, which is written
 * by hand and keeps the comments explaining why it is shaped as it is.
 */
`;

function exportDocument() {
  const python = process.env.PYTHON ?? "python3";
  const source =
    "import json,sys; from backend.app import create_app; " +
    "sys.stdout.write(json.dumps(create_app().openapi()))";
  return execFileSync(python, ["-c", source], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

const document = JSON.parse(exportDocument());
const generated = BANNER + astToString(await openapiTS(document));

if (process.argv.includes("--check")) {
  let committed;
  try {
    committed = readFileSync(target, "utf8");
  } catch {
    console.error("src/api/schema.ts is missing. Run: npm run api:generate");
    process.exit(1);
  }
  if (committed !== generated) {
    console.error(
      "src/api/schema.ts is out of date with the backend's OpenAPI document.\n" +
        "Run: npm run api:generate",
    );
    process.exit(1);
  }
  console.log("src/api/schema.ts matches the backend's OpenAPI document.");
} else {
  writeFileSync(target, generated);
  console.log("wrote src/api/schema.ts");
}
