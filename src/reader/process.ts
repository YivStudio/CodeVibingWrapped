import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { readYear } from "./index.ts";

export type ReaderMessage =
  | { readonly type: "progress"; readonly share: number }
  | { readonly type: "done"; readonly year: Awaited<ReturnType<typeof readYear>> }
  | { readonly type: "failed"; readonly message: string };

const port = (
  process as unknown as { parentPort?: { postMessage: (message: ReaderMessage) => void } }
).parentPort;
const send = (message: ReaderMessage) => port?.postMessage(message);

readYear({
  home: os.homedir(),
  env: process.env,
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  rates: JSON.parse(fs.readFileSync(path.join(__dirname, "rates.json"), "utf8")),
  workerPath: path.join(__dirname, "worker.cjs"),
  onProgress: (share) => send({ type: "progress", share }),
}).then(
  (year) => {
    // Without Electron this file prints what it found, which is how it is checked.
    if (port === undefined) process.stdout.write(`${JSON.stringify(year)}\n`);
    send({ type: "done", year });
  },
  (error: unknown) => {
    if (port === undefined) throw error;
    send({ type: "failed", message: error instanceof Error ? error.message : String(error) });
  },
);
