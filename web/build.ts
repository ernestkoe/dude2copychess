// Puts the browser files of this folder into src/assets.ts, so that the Worker can serve them.
// Run `npm run web` after a change here. A test fails if it was forgotten.

import { readFileSync, writeFileSync } from "node:fs";

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");

export const assets = (): string => `// Made by web/build.ts from the files in web/. Do not edit.
export const CHESS_JS = ${JSON.stringify(read("chess.js"))};
export const TRAINER_JS = ${JSON.stringify(read("trainer.js"))};
`;

if (import.meta.main) writeFileSync(new URL("../src/assets.ts", import.meta.url), assets());
