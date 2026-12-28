import { useEffect, useEffectEvent, useState } from "react";
import { createRoot } from "react-dom/client";

import { BRAND, YEAR_NAME } from "../brand.ts";
import type { Bridge } from "../preload.ts";
import type { YearResult } from "../reader/index.ts";
import { WRAPPED_MIN_PROMPTS } from "../report/report.ts";
import { Story } from "../story/Story.tsx";

declare global {
  interface Window {
    readonly wrapped: Bridge;
  }
}

type State =
  | { readonly step: "reading"; readonly share: number }
  | { readonly step: "ready"; readonly year: YearResult }
  | { readonly step: "failed"; readonly message: string };

const START: State = { step: "reading", share: 0 };

function readYear(show: (state: State) => void) {
  window.wrapped.read((message) => {
    if (message.type === "progress") show({ step: "reading", share: message.share });
    else if (message.type === "done") show({ step: "ready", year: message.year });
    else show({ step: "failed", message: message.message });
  });
}

const savePng = async (png: Blob) => window.wrapped.saveCard(await png.arrayBuffer());

const count = (value: number) => value.toLocaleString("en");

function App() {
  const [state, setState] = useState<State>(START);
  const [playing, setPlaying] = useState(false);

  useEffect(() => readYear(setState), []);

  const year = state.step === "ready" ? state.year : null;
  const canPlay = year !== null && year.report.prompts >= WRAPPED_MIN_PROMPTS;
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (playing) return;
    if (event.key === "Enter" && canPlay && !(event.target as Element).closest("button")) {
      setPlaying(true);
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (playing && year !== null) {
    return (
      <Story
        report={year.report}
        threadTitles={year.titles}
        appearance="dark"
        savePng={savePng}
        onClose={() => setPlaying(false)}
      />
    );
  }

  const failed = year?.sources.reduce((total, source) => total + source.failed, 0) ?? 0;
  const failedNote =
    failed > 0 ? (
      <p className="cv-note">
        {count(failed)} {failed === 1 ? "file" : "files"} could not be read.
      </p>
    ) : null;
  return (
    <main className="cv-start">
      <h1 className="cv-name">
        {BRAND}
        <small>{YEAR_NAME}</small>
      </h1>
      <div className="cv-foot">
        <div role="status">
          {state.step === "failed" ? (
            <p className="cv-note" role="alert">
              Your sessions could not be read. {state.message}
            </p>
          ) : year === null ? (
            <p className="cv-note">
              Reading your Claude Code, Codex, Antigravity and T3 Code sessions. Nothing leaves this
              computer.
            </p>
          ) : canPlay ? (
            <div>
              <dl className="cv-found">
                {year.sources.map(({ name, sessions, failed: missing }) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>
                      {sessions === 0 && missing > 0
                        ? "not readable"
                        : `${count(sessions)} ${sessions === 1 ? "session" : "sessions"}`}
                    </dd>
                  </div>
                ))}
              </dl>
              {failedNote}
            </div>
          ) : (
            <>
              <p className="cv-note">
                Found {count(year.report.prompts)}{" "}
                {year.report.prompts === 1 ? "prompt" : "prompts"} from 2026. The story needs at
                least {WRAPPED_MIN_PROMPTS}. It looks for Claude Code, Codex, Antigravity and T3
                Code sessions on this computer.
              </p>
              {failedNote}
            </>
          )}
        </div>
        {state.step === "reading" ? (
          <button type="button" className="cv-go" disabled>
            <i style={{ transform: `scaleX(${state.share})` }} />
            <span>Reading {Math.round(state.share * 100)}%</span>
          </button>
        ) : canPlay ? (
          <button type="button" className="cv-go" onClick={() => setPlaying(true)}>
            <span>Play my year</span>
          </button>
        ) : (
          <button
            type="button"
            className="cv-go"
            onClick={() => {
              setState(START);
              readYear(setState);
            }}
          >
            <span>Read again</span>
          </button>
        )}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
