import { CARD_FILE, WINDOW_TITLE } from "../brand.ts";

import { T, useGT } from "./text.tsx";
import { ChevronLeftIcon, CopyIcon, DownloadIcon, RotateCwIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "./button.tsx";
import { CARD_INSET, type CardFrame, fit, measure, type Scene } from "./scene.ts";

/* The least height and width of a control in the grid. Keep the height in sync with styles.ts. */
const TOUCH = 44;
export const FRAME_PAIR_WIDTH = 2 * TOUCH + 2;
const MIN_GRID_WIDTH = 2 * TOUCH + FRAME_PAIR_WIDTH + 2 * 8;

export const clamp = (lo: number, v: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const cssVars = (vars: Record<string, string | number>): CSSProperties =>
  vars as unknown as CSSProperties;
export const d = (ms: number): CSSProperties => cssVars({ "--d": `${ms}ms` });

/** The screen, and the sizes slides take from it. */
export interface Vp {
  readonly w: number;
  readonly h: number;
  readonly m: number;
  readonly portrait: boolean;
  /** Where a slide's sentence starts: below the top margin. */
  readonly top: number;
}

export function metrics(w: number, h: number): Vp {
  const portrait = w < h;
  return {
    w,
    h,
    portrait,
    m: clamp(24, w * 0.044, 88),
    top: Math.round(portrait ? clamp(40, h * 0.074, 80) : clamp(34, h * 0.07, 80)),
  };
}

const CTL_H = 36;
const TBTN = 48;

export function transportBottom(h: number) {
  return clamp(14, h * 0.03, 28);
}

const captionSize = ({ w, h, portrait }: Vp) =>
  Math.round(portrait ? clamp(26, w * 0.082, 52) : clamp(26, Math.min(w * 0.032, h * 0.062), 60));

export function finaleLayout(v: Vp) {
  const { w, h, m, portrait } = v;
  const bar = !portrait && w >= 820;
  const gap = Math.round(clamp(10, h * 0.018, 18));
  const controlsBottom = transportBottom(h);
  const top = Math.round(clamp(16, h * 0.032, 34) + gap + captionSize(v) * 1.1 + gap);
  const ctlGap = 10;
  const bottom = Math.round(controlsBottom + ctlGap + (bar ? TOUCH : TOUCH * 2 + 8 + 4));
  const side = portrait ? 16 : m;
  const card = portrait ? CARD_INSET.port : CARD_INSET.land;
  const aspect = card.width / card.height;
  const cw = Math.max(120, Math.floor(Math.min(w - 2 * side, (h - top - bottom) * aspect)));
  const ch = portrait ? cw / aspect : Math.round(cw / aspect);
  const cx = (w - cw) / 2;
  const cy = Math.round(top + (h - top - bottom - ch) / 2);
  const edge = portrait
    ? cx + (cw * card.pad) / card.width
    : Math.round(Math.max(side, Math.min(cx, w / 2 - 420)));
  return { bar, cw, ch, cx, cy, edge, ctlBottom: Math.round(controlsBottom + (TBTN - CTL_H) / 2) };
}

export function smoothPath(pts: readonly (readonly [number, number])[]): string {
  // Between a steep fall and a flat stretch the curve would swing below its lowest point.
  const lowest = Math.max(...pts.map(([, y]) => y));
  const y = (value: number) => Math.min(value, lowest).toFixed(1);
  let out = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    out += ` C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)},${y(p1[1] + (p2[1] - p0[1]) / 6)} ${(
      p2[0] -
      (p3[0] - p1[0]) / 6
    ).toFixed(1)},${y(p2[1] - (p3[1] - p1[1]) / 6)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return out;
}

function SceneSvg({
  scene,
  id,
  label,
}: {
  readonly scene: Scene;
  readonly id: string;
  readonly label: string;
}) {
  const nodes: ReactNode[] = [];
  for (let i = 0; i < scene.prims.length; i++) {
    const p = scene.prims[i]!;
    const key = `${id}-p-${i}`;
    if (p.k === "rect") {
      nodes.push(
        <rect
          key={key}
          x={p.x}
          y={p.y}
          width={p.w}
          height={p.h}
          rx={Math.max(0, Math.min(p.r, p.w / 2, p.h / 2))}
          fill={p.fill}
        />,
      );
    } else if (p.k === "mark") {
      nodes.push(
        <g
          key={key}
          fill={p.fill}
          transform={`translate(${p.x} ${p.y}) scale(${p.scale}) translate(${-p.mark.x} ${-p.mark.y})`}
        >
          {p.mark.paths.map((path) => (
            <path key={path.d} {...path} />
          ))}
        </g>,
      );
    } else {
      nodes.push(
        <text
          key={key}
          x={p.x}
          y={p.y}
          fill={p.fill}
          fontSize={p.size}
          fontWeight={p.weight}
          letterSpacing={p.track * p.size}
          textAnchor={p.anchor}
        >
          {p.s}
        </text>,
      );
    }
  }
  return (
    <svg
      viewBox={`0 0 ${scene.W} ${scene.H}`}
      role="img"
      aria-label={label}
      textRendering="geometricPrecision"
    >
      {nodes}
    </svg>
  );
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** The share card with everything to do with it: frame, copy, save, back and replay. */
export function CardStage({
  vp,
  scene,
  caption,
  frame,
  setFrame,
  exportPng,
  onBack,
  onReplay,
  onClose,
}: {
  readonly vp: Vp;
  readonly scene: Scene;
  /** A sentence over the card. It is not part of the picture. */
  readonly caption: string;
  readonly frame: CardFrame;
  readonly setFrame: (next: CardFrame) => void;
  readonly exportPng: () => Promise<Blob>;
  readonly onBack: () => void;
  readonly onReplay: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { w, portrait } = vp;
  const { bar, cw, ch, cx, cy, edge, ctlBottom } = finaleLayout(vp);
  const [note, setNote] = useState<{ action: "copy" | "save"; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const noteTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(noteTimer.current), []);

  const run = async (action: "copy" | "save", work: () => Promise<boolean>) => {
    if (busy) return;
    setBusy(true);
    const ok = await work().then(
      (tell) => (tell ? true : null),
      () => false,
    );
    setBusy(false);
    if (ok === null) return;
    window.clearTimeout(noteTimer.current);
    setNote({ action, ok });
    noteTimer.current = window.setTimeout(() => setNote(null), 1800);
  };
  const save = () =>
    run("save", async () => {
      const png = await exportPng();
      const url = URL.createObjectURL(png);
      const link = Object.assign(document.createElement("a"), {
        href: url,
        download: CARD_FILE,
      });
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      return true;
    });
  const copyImage = () =>
    run("copy", async () => {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": exportPng() })]);
      return true;
    });

  const gridEdge = portrait ? Math.min(edge, (w - MIN_GRID_WIDTH) / 2) : cx;
  const saveLabel = bar ? gt`Save PNG` : gt`Save`;
  const copyLabel = bar ? gt`Copy Image` : gt`Copy`;
  // Long words leave no room for icons in a narrow window.
  const widest = Math.max(
    ...[gt`Close`, copyLabel, saveLabel].map((label) => 42 + measure(label, 13, 500, 0)),
  );
  const iconsOnly = !bar && widest * 3 + 16 > w - 2 * gridEdge;
  const said = (action: "copy" | "save", label: string) =>
    note?.action === action
      ? note.ok
        ? action === "copy"
          ? gt`Copied`
          : gt`Saved`
        : gt`Failed`
      : iconsOnly
        ? null
        : label;

  const close = (
    <Button onClick={onClose}>
      <T>Close</T>
    </Button>
  );
  const frames = (
    <div className="hz-themes" role="group" aria-label={gt`Card frame`}>
      {(
        [
          ["dark", "#0B0D12", gt`Dark`],
          ["light", "#F4F2EC", gt`Light`],
        ] as const
      ).map(([id, swatch, label]) => (
        <button
          key={id}
          type="button"
          aria-label={label}
          aria-pressed={frame === id}
          onClick={() => setFrame(id)}
        >
          <span className="hz-swatch" style={{ background: swatch }} />
          {bar ? label : null}
        </button>
      ))}
    </div>
  );
  const copy = (
    <Button aria-label={gt`Copy Image`} onClick={() => void copyImage()}>
      <CopyIcon />
      {said("copy", copyLabel)}
    </Button>
  );
  const saveButton = (
    <Button aria-label={saveLabel} onClick={() => void save()}>
      <DownloadIcon />
      {said("save", saveLabel)}
    </Button>
  );

  return (
    <div className="hz-stage">
      <h2
        className="hz-abs"
        style={{
          left: cx,
          width: cw,
          top: cy - captionSize(vp) * 1.1 - Math.round(clamp(10, vp.h * 0.018, 18)),
          margin: 0,
          fontSize: fit(caption, captionSize(vp), 700, -0.05, cw),
          fontWeight: 700,
          lineHeight: 1.1,
          letterSpacing: "-0.05em",
          whiteSpace: "nowrap",
        }}
      >
        <span className="hz-mask">
          <span className="hz-up" style={d(260)}>
            {caption}
          </span>
        </span>
      </h2>
      <div className="hz-card-wrap" style={{ left: cx, top: cy }}>
        <div className="hz-card" style={{ width: cw, height: ch, borderRadius: 24 }}>
          <SceneSvg
            scene={scene}
            id={`card-${portrait ? "port" : "land"}-${frame}`}
            label={`${WINDOW_TITLE} share card`}
          />
        </div>
      </div>
      {bar ? (
        <>
          <div className="hz-ctl-row hz-fade" style={{ left: edge, bottom: ctlBottom, ...d(620) }}>
            {close}
            {frames}
          </div>
          <div className="hz-ctl-row hz-fade" style={{ right: edge, bottom: ctlBottom, ...d(700) }}>
            {copy}
            {saveButton}
          </div>
        </>
      ) : (
        <div
          className="hz-ctl-grid hz-fade"
          style={{ left: gridEdge, right: gridEdge, top: cy + ch + 10, ...d(620) }}
        >
          <div className="hz-ctl-actions">
            {close}
            {copy}
            {saveButton}
          </div>
          <Button aria-label={gt`Previous`} onClick={onBack}>
            <ChevronLeftIcon />
            {iconsOnly ? null : <T>Back</T>}
          </Button>
          {frames}
          <Button aria-label={gt`Replay`} onClick={onReplay}>
            {iconsOnly ? null : <T>Replay</T>}
            <RotateCwIcon />
          </Button>
        </div>
      )}
    </div>
  );
}
