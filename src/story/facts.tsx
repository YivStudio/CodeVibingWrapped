import { useMemo } from "react";

import type { ToolKind } from "../report/extras.ts";
import * as format from "./format.ts";
import { Count, Key, Label, labelSize, Slide } from "./parts.tsx";
import type { SlideProps } from "./slides.tsx";
import { clamp, d, type Vp } from "./stage.tsx";

const DAY_MS = 86_400_000;
const number = (value: number) => Math.round(value).toLocaleString("en");
const compact = (value: number) =>
  value.toLocaleString("en", {
    notation: "compact",
    compactDisplay: "long",
    maximumSignificantDigits: 3,
  });
const bigLabel = (vp: Vp) => (vp.portrait ? 16 : clamp(17, vp.w * 0.0165, 28));

function Swatch({ color }: { readonly color: string }) {
  return (
    <span
      style={{
        display: "inline-block",
        width: "0.72em",
        height: "0.72em",
        marginRight: "0.5em",
        borderRadius: "0.18em",
        background: color,
      }}
    />
  );
}

/* ───────────────────────── Streak ───────────────────────── */

/** The year as a calendar with the longest streak marked. */
export function StreakSlide({ report, vp }: SlideProps) {
  const { from, to, days } = report.streak!;
  const active = new Map(report.daily.map(({ day, prompts }) => [Date.parse(day), prompts]));
  const most = Math.max(...active.values());
  const [first, last] = [Date.parse(from), Date.parse(to)];
  // From the month it began: a year that starts in October has nothing to show before.
  const start = new Date(report.since!);
  const opening = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1);
  const closing = Date.UTC(start.getUTCFullYear(), 11, 31);
  const monday = opening - ((new Date(opening).getUTCDay() + 6) % 7) * DAY_MS;
  const weeks = Math.floor((closing - monday) / DAY_MS / 7) + 1;
  // A long year reads across on a wide window and down on a tall one.
  const across = !vp.portrait || weeks <= 18;
  const columns = across ? weeks : 7;
  const rows = across ? 7 : weeks;
  const cells = Array.from({ length: weeks * 7 }, (_, index) => monday + index * DAY_MS).filter(
    (at) => at >= opening && at <= closing,
  );
  const place = (at: number) => {
    const index = Math.round((at - monday) / DAY_MS);
    const [week, day] = [Math.floor(index / 7), index % 7];
    return across ? { x: week, y: day } : { x: day, y: week };
  };
  const months = Array.from({ length: 12 }, (_, month) =>
    Date.UTC(start.getUTCFullYear(), month, 1),
  ).filter((at) => at >= opening);
  const words = across ? 1.1 : 2.4;
  return (
    <Slide
      vp={vp}
      title={
        <>
          You prompted{" "}
          <Key>
            <Count to={days} ms={300} dur={1200} fmt={number} /> days
          </Key>{" "}
          in a row.
        </>
      }
      line={
        <>
          {format.longDays(from, to, "en")}. You were here on <b>{number(report.daily.length)}</b>{" "}
          days in all.
        </>
      }
    >
      <svg
        viewBox={
          across
            ? `0 ${-words} ${columns} ${rows + words}`
            : `${-words} 0 ${columns + words} ${rows}`
        }
        preserveAspectRatio="xMinYMid meet"
        role="img"
        aria-label={`A calendar with ${days} days in a row marked`}
        style={{ flex: 1, minHeight: 0, width: "100%" }}
      >
        {months.map((at) => {
          const { x, y } = place(at);
          return (
            <text
              key={at}
              x={across ? x : -0.4}
              y={across ? -0.38 : y + 0.72}
              textAnchor={across ? "start" : "end"}
              fontSize={0.56}
              fontWeight={600}
              fill="var(--hg-dim)"
            >
              {format.shortMonth(new Date(at).toISOString().slice(0, 10), "en")}
            </text>
          );
        })}
        {cells.map((at) => {
          const { x, y } = place(at);
          const prompts = active.get(at) ?? 0;
          const own = at >= first && at <= last;
          return (
            <rect
              key={at}
              className={own ? "wr-day" : undefined}
              x={x + 0.06}
              y={y + 0.06}
              width={0.88}
              height={0.88}
              rx={0.2}
              fill={own ? "var(--hg-accent)" : "var(--hg-ink)"}
              fillOpacity={own ? 1 : prompts === 0 ? 0.08 : 0.24 + 0.5 * (prompts / most)}
              style={
                own
                  ? {
                      transformBox: "fill-box",
                      ...d(
                        400 + Math.round(((at - first) / Math.max(DAY_MS, last - first)) * 1100),
                      ),
                    }
                  : undefined
              }
            />
          );
        })}
      </svg>
    </Slide>
  );
}

/* ───────────────────────── Tokens ───────────────────────── */

/** "War and Peace" in English, at about 1.3 tokens a word. */
const WAR_AND_PEACE = 760_000;

/** All tokens as one field of squares, so the shares keep their true size. */
export function TokensSlide({ report, vp }: SlideProps) {
  const { cached, fresh, written } = report.tokens!;
  const read = cached + fresh;
  const total = read + written;
  const books = read / WAR_AND_PEACE;
  const columns = vp.portrait ? 20 : 50;
  const rows = vp.portrait ? 25 : 16;
  const count = columns * rows;
  const wrote = Math.max(1, Math.round((written / total) * count));
  const first = Math.max(1, Math.round((fresh / total) * count));
  const kinds = [
    { name: "read again from a cache", value: cached, color: "rgba(247,242,255,.2)" },
    { name: "read for the first time", value: fresh, color: "#A98BFF" },
    { name: "written by your agents", value: written, color: "var(--hg-accent)" },
  ];
  const squares = (from: number, to: number) =>
    Array.from({ length: Math.max(0, to - from) }, (_, index) => {
      const at = from + index;
      return `M${Math.floor(at / rows) + 0.08} ${(at % rows) + 0.08}h.84v.84h-.84z`;
    }).join("");
  return (
    <Slide
      vp={vp}
      title={
        <>
          Your agents read <Key>{compact(read)}</Key> tokens.
        </>
      }
      line={
        books >= 2 ? (
          <>
            That is <b>{number(books)}</b> times <i>War and Peace</i>. They wrote{" "}
            <b>{compact(written)}</b>.
          </>
        ) : (
          <>
            They wrote <b>{compact(written)}</b>.
          </>
        )
      }
    >
      <svg
        className="wr-reveal"
        viewBox={`0 0 ${columns} ${rows}`}
        preserveAspectRatio="xMinYMid meet"
        aria-hidden="true"
        style={{ flex: 1, minHeight: 0, width: "100%", ...d(250) }}
      >
        <path d={squares(0, count - wrote - first)} fill={kinds[0]!.color} />
        <path d={squares(count - wrote - first, count - wrote)} fill={kinds[1]!.color} />
        <path d={squares(count - wrote, count)} fill={kinds[2]!.color} />
      </svg>
      <div
        className="hz-fade"
        style={{ display: "flex", flexWrap: "wrap", gap: "6px 26px", marginTop: 14, ...d(900) }}
      >
        {kinds.map(({ name, value, color }) => (
          <Label key={name} vp={vp}>
            <Swatch color={color} />
            <span style={{ color: "var(--hg-ink)" }}>{compact(value)}</span> {name}
          </Label>
        ))}
      </div>
    </Slide>
  );
}

/* ───────────────────────── Tools ───────────────────────── */

const TOOL_NAMES: Readonly<Record<ToolKind, string>> = {
  shell: "Ran a command",
  read: "Read a file",
  edit: "Changed a file",
  search: "Searched files",
  web: "Went online",
  browser: "Used a browser",
  agents: "Asked another agent",
  other: "Used another tool",
};

export function ToolsSlide({ report, vp }: SlideProps) {
  const { total, kinds, programs } = report.tools!;
  const [favourite, second, third] = programs;
  const most = kinds[0]!.count;
  const size = bigLabel(vp);
  return (
    <Slide
      vp={vp}
      title={
        <>
          Your agents used a tool{" "}
          <Key>
            <Count to={total} ms={250} dur={1500} fmt={number} /> times
          </Key>
          .
        </>
      }
      line={
        favourite === undefined ? undefined : (
          <>
            Their favourite program was <b>{favourite.name}</b>, with {number(favourite.count)}{" "}
            runs.
            {second && third ? ` Then ${second.name} and ${third.name}.` : null}
          </>
        )
      }
    >
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "grid",
          gridAutoRows: "minmax(0, 1fr)",
          gridTemplateColumns: vp.portrait ? "auto minmax(0,1fr)" : "auto minmax(0,1fr)",
          gap: `${clamp(4, vp.h * 0.012, 12)}px ${vp.portrait ? 12 : 22}px`,
          alignItems: "center",
        }}
      >
        {kinds.map(({ kind, count }, index) => (
          <div key={kind} style={{ display: "contents" }}>
            <Label vp={vp} strong style={{ fontSize: size }}>
              {TOOL_NAMES[kind]}
            </Label>
            <div style={{ height: "100%", display: "flex", alignItems: "center", gap: 12 }}>
              <span
                className="wr-run"
                style={{
                  // The count needs room beside even the longest bar.
                  width: `calc((100% - ${size * 4.4}px) * ${count / most})`,
                  minWidth: 4,
                  height: `min(100%, ${clamp(18, vp.h * 0.06, 58)}px)`,
                  borderRadius: 6,
                  background: index === 0 ? "var(--hg-accent)" : "var(--hg-ink)",
                  ...d(220 + index * 80),
                }}
              />
              <Label
                vp={vp}
                strong
                style={{
                  fontSize: size,
                  fontWeight: 700,
                  letterSpacing: "-0.03em",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {number(count)}
              </Label>
            </div>
          </div>
        ))}
      </div>
    </Slide>
  );
}

/* ───────────────────────── Code ───────────────────────── */

const CODE_COLORS = ["#7CF3C2", "#7DD3FC", "#F5C2FF", "#FFD9A0", "#FF9E7A", "#C4B5FD", "#8A93A6"];
/** Round numbers a drawn line can stand for. */
const STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1_000, 2_000, 2_500, 5_000, 10_000];

/** The indent and length of a drawn line of code, the same every time. */
function codeLine(seed: number) {
  const random = (salt: number) => {
    const wave = Math.sin(seed * 12.9898 + salt * 78.233) * 43_758.5453;
    return wave - Math.floor(wave);
  };
  // Blocks open, go two steps in, and close again.
  const indent = [0, 1, 2, 2, 1, 2, 1, 0][seed % 8]! * 0.09;
  return { indent, length: (0.28 + random(1) * 0.66) * (1 - indent) };
}

/** Each language is a file seen from far away, as long as what agents wrote in it. */
export function CodeSlide({ report, vp }: SlideProps) {
  const { added, removed, languages } = report.code!;
  const room = vp.portrait ? 4 : 6;
  const shown = languages.slice(0, languages.length > room + 1 ? room : room + 1);
  const rest = languages.slice(shown.length).reduce((total, { count }) => total + count, 0);
  const columns = rest > 0 ? [...shown, { name: "The rest", count: rest }] : shown;
  const most = Math.max(...columns.map(({ count }) => count));
  const rows = vp.portrait ? 44 : 34;
  const each = STEPS.find((step) => most / step <= rows) ?? Math.ceil(most / rows);
  return (
    <Slide
      vp={vp}
      title={
        <>
          Your agents wrote{" "}
          <Key>
            <Count to={added} ms={250} dur={1500} fmt={number} />
          </Key>{" "}
          lines.
        </>
      }
      line={
        <>
          Most of it was <b>{languages.find(({ name }) => name !== "Other")?.name ?? "code"}</b>.
          They took {number(removed)} lines out again.
        </>
      }
    >
      <div style={{ flex: 1, minHeight: 0, display: "flex", gap: vp.portrait ? 12 : 26 }}>
        {columns.map(({ name, count }, column) => (
          <div
            key={name}
            style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 2, overflow: "hidden" }}>
              <Label vp={vp} strong style={{ fontSize: vp.portrait ? 13 : bigLabel(vp) }}>
                {name}
              </Label>
              <Label vp={vp}>{number(count)}</Label>
            </div>
            <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
              {Array.from({ length: Math.max(1, Math.round(count / each)) }, (_, row) => {
                const { indent, length } = codeLine(row + column * 131);
                return (
                  <span
                    key={row}
                    className="hz-lit"
                    style={{
                      position: "absolute",
                      top: `${(row / rows) * 100}%`,
                      left: `${indent * 100}%`,
                      width: `${length * 100}%`,
                      height: `calc(${100 / rows}% - ${vp.portrait ? 3 : 4}px)`,
                      borderRadius: 3,
                      background: CODE_COLORS[column % CODE_COLORS.length],
                      ...d(200 + column * 70 + row * 34),
                    }}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <Label vp={vp} style={{ marginTop: 10 }}>
        {each === 1 ? "Each line is a line." : `Each line here is ${number(each)} lines.`}
      </Label>
    </Slide>
  );
}

/* ───────────────────────── Shipped ───────────────────────── */

export function ShippedSlide({ report, vp }: SlideProps) {
  const { commits, pushes, pullRequests, daily } = report.shipped!;
  const first = Date.parse(daily[0]!.day);
  const span = Math.round((Date.parse(daily.at(-1)!.day) - first) / DAY_MS) + 1;
  const width = vp.w - vp.m * 2;
  const height = vp.h * (vp.portrait ? 0.46 : 0.44);
  const most = Math.max(...daily.map((day) => day.commits + day.pullRequests));
  const step = Math.min(width / span, 56);
  // As many dots side by side as make them largest while the busiest day still fits.
  const { across, pitch } = [1, 2, 3, 4, 5, 6]
    .map((dotsAcross) => ({
      across: dotsAcross,
      pitch: Math.min((step * 0.94) / dotsAcross, height / Math.ceil(most / dotsAcross), 26),
    }))
    .reduce((a, b) => (b.pitch > a.pitch ? b : a));
  const dots = daily.flatMap(({ day, commits: made, pullRequests: opened }) => {
    const x = Math.round((Date.parse(day) - first) / DAY_MS) * step;
    return Array.from({ length: made + opened }, (_, index) => ({
      x: x + (index % across) * pitch + pitch / 2,
      y: height - Math.floor(index / across) * pitch - pitch / 2,
      isPullRequest: index >= made,
    }));
  });
  const drawn = (isPullRequest: boolean) =>
    dots
      .filter((dot) => dot.isPullRequest === isPullRequest)
      .map(({ x, y }) => {
        const r = pitch * 0.4;
        return `M${x - r} ${y}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`;
      })
      .join("");
  return (
    <Slide
      vp={vp}
      title={
        <>
          Your agents made{" "}
          <Key>
            <Count to={commits} ms={250} dur={1400} fmt={number} /> commits
          </Key>
          .
        </>
      }
      line={
        <>
          They pushed <b>{number(pushes)}</b> {pushes === 1 ? "time" : "times"}
          {pullRequests > 0 ? (
            <>
              {" "}
              and opened <b>{number(pullRequests)}</b> pull{" "}
              {pullRequests === 1 ? "request" : "requests"}
            </>
          ) : null}
          .
        </>
      }
    >
      <div style={{ flex: 1, minHeight: 0, display: "flex", alignItems: "flex-end" }}>
        <svg
          className="wr-reveal"
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="xMinYMax meet"
          aria-hidden="true"
          style={{
            width: "100%",
            height: "100%",
            maxHeight: height,
            borderBottom: "3px solid var(--hg-ink)",
            ...d(250),
          }}
        >
          <path d={drawn(false)} fill="var(--hg-ink)" />
          <path d={drawn(true)} fill="var(--hg-accent)" />
        </svg>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 10, gap: 16 }}>
        <Label vp={vp}>
          {format.shortDay(daily[0]!.day, "en")} to {format.shortDay(daily.at(-1)!.day, "en")}
        </Label>
        <span style={{ display: "flex", gap: 20 }}>
          <Label vp={vp}>
            <Swatch color="var(--hg-ink)" />
            Commit
          </Label>
          {pullRequests > 0 ? (
            <Label vp={vp}>
              <Swatch color="var(--hg-accent)" />
              Pull request
            </Label>
          ) : null}
        </span>
      </div>
    </Slide>
  );
}

/* ───────────────────────── Projects ───────────────────────── */

interface Tile {
  readonly name: string;
  readonly count: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Fills a rectangle with tiles as large as their counts, each row as close to square as it gets. */
function layTiles(
  items: ReadonlyArray<{ readonly name: string; readonly count: number }>,
  width: number,
  height: number,
): ReadonlyArray<Tile> {
  const tiles: Tile[] = [];
  let [x, y, w, h] = [0, 0, width, height];
  let left = items.reduce((total, { count }) => total + count, 0);
  let rest = items;
  while (rest.length > 0) {
    const side = Math.min(w, h);
    const area = (w * h) / left;
    const worst = (row: typeof items) => {
      const sum = row.reduce((total, { count }) => total + count, 0) * area;
      return Math.max(
        ...row.map(({ count }) => {
          const ratio = (count * area * side * side) / (sum * sum);
          return Math.max(ratio, 1 / ratio);
        }),
      );
    };
    let size = 1;
    while (size < rest.length && worst(rest.slice(0, size + 1)) <= worst(rest.slice(0, size))) {
      size += 1;
    }
    const row = rest.slice(0, size);
    const sum = row.reduce((total, { count }) => total + count, 0);
    const depth = (sum * area) / side;
    let along = 0;
    for (const { name, count } of row) {
      const length = (count / sum) * side;
      tiles.push(
        w >= h
          ? { name, count, x, y: y + along, w: depth, h: length }
          : { name, count, x: x + along, y, w: length, h: depth },
      );
      along += length;
    }
    if (w >= h) [x, w] = [x + depth, w - depth];
    else [y, h] = [y + depth, h - depth];
    left -= sum;
    rest = rest.slice(size);
  }
  return tiles;
}

export function ProjectsSlide({ report, vp }: SlideProps) {
  const { list, total } = report.projects!;
  const top = list[0]!;
  const room = vp.portrait ? 7 : 9;
  const shown = list.slice(0, list.length > room + 1 ? room : room + 1);
  const rest = list.slice(shown.length);
  const tiles = useMemo(
    () =>
      layTiles(
        [
          ...shown,
          ...(rest.length > 0
            ? [
                {
                  name: `${rest.length} more`,
                  count: rest.reduce((sum, { count }) => sum + count, 0),
                },
              ]
            : []),
        ],
        100,
        vp.portrait ? 130 : 42,
      ),
    [shown, rest, vp.portrait],
  );
  const height = vp.portrait ? 130 : 42;
  return (
    <Slide
      vp={vp}
      title={
        <>
          <Key>{top.name}</Key> got {format.percent(top.count / total, "en")} of your prompts.
        </>
      }
      line={
        <>
          You worked in <b>{number(list.length)}</b> folders. The share card leaves their names out.
        </>
      }
    >
      <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
        {tiles.map(({ name, count, x, y, w, h }, index) => {
          const wide = (w / 100) * (vp.w - vp.m * 2);
          const size = clamp(
            11,
            Math.min((wide - 40) / Math.max(4, name.length * 0.6), vp.h * 0.06),
            46,
          );
          return (
            <div
              key={name}
              className="hz-fade"
              style={{
                position: "absolute",
                left: `${x}%`,
                top: `${(y / height) * 100}%`,
                width: `calc(${w}% - 6px)`,
                height: `calc(${(h / height) * 100}% - 6px)`,
                boxSizing: "border-box",
                overflow: "hidden",
                padding: wide > 90 ? "12px 14px" : "6px 8px",
                borderRadius: 10,
                color: index === 0 ? "#1A1300" : "var(--hg-ink)",
                background:
                  index === 0
                    ? "var(--hg-accent)"
                    : `color-mix(in srgb,var(--hg-ink) ${Math.max(9, 30 - index * 3)}%,var(--hg-bg))`,
                ...d(200 + index * 70),
              }}
            >
              <div
                title={name}
                style={{
                  fontSize: size,
                  fontWeight: 700,
                  lineHeight: 1.1,
                  letterSpacing: "-0.035em",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {name}
              </div>
              <div style={{ fontSize: labelSize(vp), fontWeight: 600, marginTop: 3, opacity: 0.8 }}>
                {number(count)}
              </div>
            </div>
          );
        })}
      </div>
    </Slide>
  );
}

/* ───────────────────────── Phrases ───────────────────────── */

/** The prompts a person sends over and over, as they would look in a chat. */
export function PhrasesSlide({ report, vp }: SlideProps) {
  const { list, agreed, stopped } = report.phrases!;
  const top = list[0]!;
  const shown = list.slice(0, vp.h < 620 ? 4 : 5);
  const times = (count: number) => (count === 1 ? "once" : `${number(count)} times`);
  return (
    <Slide
      vp={vp}
      title={
        <>
          You said <Key>“{top.name}”</Key> {times(top.count)}.
        </>
      }
      line={
        agreed > 0 && stopped > 0 ? (
          <>
            Agents told you that you were right <b>{times(agreed)}</b>. You stopped them{" "}
            <b>{times(stopped)}</b>.
          </>
        ) : agreed > 0 ? (
          <>
            Agents told you that you were right <b>{times(agreed)}</b>.
          </>
        ) : stopped > 0 ? (
          <>
            You stopped them mid-sentence <b>{times(stopped)}</b>.
          </>
        ) : undefined
      }
    >
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-end",
          justifyContent: "center",
          gap: clamp(8, vp.h * 0.018, 16),
        }}
      >
        {shown.map(({ name, count }, index) => {
          const size = (vp.portrait ? 24 : clamp(24, vp.h * 0.062, 60)) * (1 - index * 0.13);
          return (
            <div
              key={name}
              className="hz-fade"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 16,
                maxWidth: "100%",
                ...d(250 + index * 190),
              }}
            >
              <Label
                vp={vp}
                strong
                style={{ fontSize: Math.max(13, size * 0.56), fontWeight: 700 }}
              >
                {number(count)}×
              </Label>
              <span
                style={{
                  minWidth: 0,
                  padding: "0.36em 0.72em 0.42em",
                  borderRadius: "0.72em 0.72em 0.16em 0.72em",
                  background: index === 0 ? "var(--hg-accent)" : "var(--hg-ink)",
                  color: "#FFF6EE",
                  fontSize: size,
                  fontWeight: 600,
                  lineHeight: 1.15,
                  letterSpacing: "-0.03em",
                }}
              >
                {name}
              </span>
            </div>
          );
        })}
      </div>
    </Slide>
  );
}
