import { parentPort } from "node:worker_threads";

import { readClaudeTranscript, readCodexTranscript } from "./transcripts.ts";

export interface TranscriptJob {
  readonly source: "claudeAgent" | "codex";
  readonly path: string;
}

const port = parentPort!;

port.on("message", (job: TranscriptJob) => {
  const read = job.source === "codex" ? readCodexTranscript : readClaudeTranscript;
  void read(job.path).then(
    (part) => port.postMessage({ part }),
    () => port.postMessage({ part: null, failed: true }),
  );
});
