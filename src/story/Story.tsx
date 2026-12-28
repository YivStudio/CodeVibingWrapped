import type { WrappedReport } from "../report/report.ts";
import { part, plural, T, useGT, useLocale } from "./text.tsx";
import { ChevronLeftIcon, ChevronRightIcon, PauseIcon, PlayIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "./useStableCallback.ts";
import { observeResize } from "./observeResize.ts";

import { Button } from "./button.tsx";
import {
  CodeSlide,
  PhrasesSlide,
  ProjectsSlide,
  ShippedSlide,
  StreakSlide,
  TokensSlide,
  ToolsSlide,
} from "./facts.tsx";
import * as format from "./format.ts";
import { type CardFrame, ensureWrappedFonts } from "./scene.ts";
import { buildShareCard, exportShareCard, type ShareCardCopy } from "./shareCard.ts";
import {
  AgentsSlide,
  AwaySlide,
  ENDING,
  FamiliesSlide,
  HandoffsSlide,
  HoursSlide,
  LaunchesSlide,
  LongestThreadSlide,
  LOOKS,
  MainModelSlide,
  PromptsPerDaySlide,
  type SlideId,
  type SlideLook,
  slidesOf,
  SpendSlide,
  StartSlide,
  TitleSlide,
  WorkdaySlide,
} from "./slides.tsx";

import {
  CardStage,
  clamp,
  cssVars,
  finaleLayout,
  metrics,
  prefersReducedMotion,
  type Vp,
} from "./stage.tsx";
import { WRAPPED_CSS } from "./styles.ts";

const lookOf = (id: SlideId): SlideLook => (id === "finale" ? ENDING : LOOKS[id]);

const slideVars = (look: SlideLook, vp: Vp) =>
  cssVars({
    "--hz-m": `${look.id === "finale" && vp.portrait ? finaleLayout(vp).edge : vp.m}px`,
    "--hg-bg": look.bg,
    "--hg-ink": look.ink,
    "--hg-dim": look.dim,
    "--hg-accent": look.accent,
    "--hg-chrome": look.dark ? "#F5F6F8" : "#111318",
  });

function useShareCopy(report: WrappedReport): ShareCardCopy {
  const gt = useGT();
  const locale = useLocale();
  const days = report.mainModel?.ranking[0]?.days ?? 0;
  const agents = report.peakAgents;
  const busiest = Math.max(0, ...report.daily.map(({ prompts }) => prompts));
  return {
    locale,
    mainModel: gt`My main model`,
    mainModelDays: gt`for ${plural(
      { count: days },
      {
        one: part`${{ formatted: format.count(days, locale) }} day`,
        other: part`${{ formatted: format.count(days, locale) }} days`,
      },
    )}`,
    prompts: gt`${plural({ count: report.prompts }, { one: "prompt", other: "prompts" })}`,
    longestThread: gt`${plural(
      { count: report.longestThread?.prompts ?? 0 },
      { one: "prompt in one thread", other: "prompts in one thread" },
    )}`,
    threads: gt`${plural({ count: report.settledThreads }, { one: "thread done", other: "threads done" })}`,
    agents: gt`${plural({ count: agents }, { one: "agent at once", other: "agents at once" })}`,
    busiestDay: gt`${plural({ count: busiest }, { one: "prompt in one day", other: "prompts in one day" })}`,
    activeDays: gt`${plural(
      { count: report.daily.length },
      { one: "active day", other: "active days" },
    )}`,
    workdayHours: gt`${plural(
      { count: Math.round(report.workday?.agentHours ?? 0) },
      { one: "agent hour in one day", other: "agent hours in one day" },
    )}`,
    busiestHour: gt`my busiest hour`,
    wrapped: gt`Wrapped ${{ year: String(report.year) }}`,
  };
}

export function Story({
  report,
  appearance,
  threadTitles,
  savePng,
  onClose,
}: {
  readonly report: WrappedReport;
  readonly appearance: CardFrame;
  readonly threadTitles?: Readonly<Record<string, string>> | undefined;
  readonly savePng: (png: Blob) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const canvasRef = useRef<HTMLDivElement>(null);
  const [vp, setVp] = useState(() => metrics(window.innerWidth, window.innerHeight));
  const [at, setAt] = useState(() => ({ index: 0, run: 1 }));
  const shareCopy = useShareCopy(report);
  const slides = slidesOf(report);
  const last = slides.length - 1;
  const [curtain, setCurtain] = useState<{
    look: SlideLook;
    dir: "next" | "prev";
    run: number;
  } | null>(null);
  const [paused, setPaused] = useState(prefersReducedMotion);
  const [frame, setFrame] = useState<CardFrame>(appearance);
  const [, setFontsReady] = useState(false);
  const swipe = useRef<{ x: number; y: number } | null>(null);

  const id = slides[at.index]!;
  const look = lookOf(id);

  const goTo = useStableCallback((next: number) => {
    const index = clamp(0, next, last);
    if (index === at.index) return;
    if (!prefersReducedMotion()) {
      setCurtain({ look, dir: index > at.index ? "next" : "prev", run: at.run });
    }
    setAt({ index, run: at.run + 1 });
  });
  const toggle = useStableCallback(() => {
    if (at.index === last) {
      setPaused(prefersReducedMotion());
      goTo(0);
    } else setPaused((value) => !value);
  });
  const step = useStableCallback((delta: number) => goTo(at.index + delta));
  const close = useStableCallback(onClose);
  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const read = () => setVp(metrics(element.clientWidth, element.clientHeight));
    read();
    return observeResize(element, read);
  }, []);
  useEffect(() => {
    let alive = true;
    void ensureWrappedFonts().then(() => alive && setFontsReady(true));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") close();
      else if (event.key === "ArrowRight") step(1);
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === " ") {
        if (document.activeElement?.closest("button, a[href], input, select, textarea")) return;
        if (!event.repeat) toggle();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [close, step, toggle]);

  const threadTitle = (threadId: string) => threadTitles?.[threadId];
  const props = { report, vp, look, threadTitle };

  const slide = () => {
    switch (id) {
      case "start":
        return <StartSlide {...props} />;
      case "streak":
        return <StreakSlide {...props} />;
      case "tokens":
        return <TokensSlide {...props} />;
      case "tools":
        return <ToolsSlide {...props} />;
      case "code":
        return <CodeSlide {...props} />;
      case "shipped":
        return <ShippedSlide {...props} />;
      case "projects":
        return <ProjectsSlide {...props} />;
      case "phrases":
        return <PhrasesSlide {...props} />;
      case "families":
        return <FamiliesSlide {...props} />;
      case "mainModel":
        return <MainModelSlide {...props} />;
      case "spend":
        return <SpendSlide {...props} />;
      case "launches":
        return <LaunchesSlide {...props} />;
      case "handoffs":
        return <HandoffsSlide {...props} />;
      case "hours":
        return <HoursSlide {...props} />;
      case "promptsPerDay":
        return <PromptsPerDaySlide {...props} />;
      case "agents":
        return <AgentsSlide {...props} />;
      case "away":
        return <AwaySlide {...props} />;
      case "longestThread":
        return <LongestThreadSlide {...props} />;
      case "workday":
        return <WorkdaySlide {...props} />;
      case "title":
        return <TitleSlide {...props} />;
      case "finale": {
        const layout = vp.portrait ? "port" : "land";
        return (
          <CardStage
            vp={vp}
            scene={buildShareCard(report, layout, frame, shareCopy)}
            caption={gt`See you next year.`}
            frame={frame}
            setFrame={setFrame}
            exportPng={() => exportShareCard(report, layout, frame, shareCopy)}
            savePng={savePng}
            onBack={() => step(-1)}
            onReplay={toggle}
            onClose={close}
          />
        );
      }
    }
  };

  const hideTransport = id === "finale" && !finaleLayout(vp).bar;

  return (
    <div
      className="hz-root hg-root"
      lang={locale}
      onClick={(event) => {
        if (event.detail > 0 && document.activeElement instanceof HTMLButtonElement) {
          document.activeElement.blur();
        }
      }}
    >
      <style>{WRAPPED_CSS}</style>
      <div
        ref={canvasRef}
        className="hz-canvas"
        data-slide={id}
        data-tone={look.dark ? "dark" : "light"}
        style={slideVars(look, vp)}
        onPointerDown={(event) => {
          swipe.current = (event.target as Element).closest("button")
            ? null
            : { x: event.clientX, y: event.clientY };
        }}
        onPointerUp={(event) => {
          const start = swipe.current;
          swipe.current = null;
          if (!start) return;
          const dx = event.clientX - start.x;
          if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(event.clientY - start.y) * 1.3) {
            step(dx < 0 ? 1 : -1);
          }
        }}
        onPointerCancel={() => {
          swipe.current = null;
        }}
      >
        <div key={at.run} className="hz-beat">
          {slide()}
        </div>

        <div className="hg-chrome">
          {hideTransport ? null : (
            <div className="hz-transport">
              <Button onClick={() => (at.index === 0 ? close() : step(-1))}>
                <ChevronLeftIcon />
                <T>Back</T>
              </Button>
              {at.index === last ? null : (
                <Button aria-pressed={paused} onClick={toggle}>
                  <span className="hz-pill">
                    <span
                      key={at.run}
                      className={`hz-pill-prog run${paused ? " hold" : ""}`}
                      style={{ background: look.accent, ...cssVars({ "--dur": `${look.dur}ms` }) }}
                      onAnimationEnd={() => step(1)}
                    />
                  </span>
                  {paused ? <PlayIcon /> : <PauseIcon />}
                  {paused ? gt`Play` : gt`Pause`}
                </Button>
              )}
              {at.index === last ? (
                <Button onClick={toggle}>
                  <T>Replay</T>
                  <RotateCwIcon />
                </Button>
              ) : (
                <Button onClick={() => step(1)}>
                  <T>Next</T>
                  <ChevronRightIcon />
                </Button>
              )}
            </div>
          )}
        </div>

        {curtain ? (
          <div
            key={curtain.run}
            className={`hg-curtain ${curtain.dir}`}
            style={slideVars(curtain.look, vp)}
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget) setCurtain(null);
            }}
          >
            <div className="hg-curtain-inner" />
          </div>
        ) : null}
      </div>
    </div>
  );
}
