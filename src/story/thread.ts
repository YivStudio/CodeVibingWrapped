import type { WrappedReport } from "../report/report.ts";

const THICK = 0.62;
const MOST_ROWS = 81;
const TONES = [
  ["#2A0B02", "#BE4114"],
  ["#FFF3E2", "#F57D4F"],
] as const;

type Piece = { readonly from: number; readonly to: number; readonly right: boolean } & (
  | { readonly x: number; readonly y: number; readonly bend?: undefined }
  | { readonly x: number; readonly y: number; readonly bend: number }
);

interface Block {
  readonly day: number;
  readonly from: number;
  readonly to: number;
}

export interface Thread {
  readonly w: number;
  readonly h: number;
  readonly thick: number;
  readonly corner: number;
  readonly gap: number;
  readonly length: number;
  readonly pieces: ReadonlyArray<Piece>;
  readonly blocks: ReadonlyArray<Block>;
}

export function layThread(
  { prompts, days }: NonNullable<WrappedReport["longestThread"]>,
  w: number,
  h: number,
): Thread {
  const fold = (rows: number) => {
    const row = h / (rows - 1 + THICK);
    const thick = row * THICK;
    const [left, right] = [(row + thick) / 2, w - (row + thick) / 2];
    const length =
      right + (right - left) * (rows - 2) + (w - left) + ((rows - 1) * Math.PI * row) / 2;
    const block = w - left < row ? 0 : Math.min(length / prompts, thick);
    return { rows, row, thick, left, right, length, block };
  };
  let best = fold(3);
  for (let rows = 5; rows <= MOST_ROWS; rows += 2) {
    const next = fold(rows);
    if (next.block > best.block) best = next;
  }
  const { rows, row, thick, left, right, length } = best;
  const pieces: Piece[] = [];
  let at = 0;
  const add = (long: number, piece: { x: number; y: number; right: boolean; bend?: number }) => {
    pieces.push({ ...piece, from: at, to: at + long });
    at += long;
  };
  for (let index = 0; index < rows; index += 1) {
    const forward = index % 2 === 0;
    const y = thick / 2 + index * row;
    const start = index === 0 ? 0 : forward ? left : right;
    const stop = index === rows - 1 ? w : forward ? right : left;
    add(Math.abs(stop - start), { x: start, y, right: forward });
    if (index < rows - 1) {
      add((Math.PI * row) / 2, { x: stop, y: y + row / 2, right: forward, bend: row / 2 });
    }
  }
  const each = length / prompts;
  const gap = Math.min(3, each * 0.2);
  const blocks = days.flatMap((entry, day) => Array.from({ length: entry.prompts }, () => day));
  return {
    w,
    h,
    thick,
    corner: Math.min(9, thick * 0.18, (each - gap) * 0.25),
    gap,
    length,
    pieces,
    blocks: blocks.map((day, index) => ({
      day,
      from: index === 0 ? -gap / 2 : index * each,
      to: index === prompts - 1 ? length + gap / 2 : (index + 1) * each,
    })),
  };
}

function trace(
  context: CanvasRenderingContext2D,
  { pieces }: Thread,
  [from, to]: readonly [number, number],
  side: number,
  back: boolean,
) {
  for (const piece of back ? pieces.toReversed() : pieces) {
    const ends = [Math.max(from, piece.from) - piece.from, Math.min(to, piece.to) - piece.from];
    if (ends[1]! - ends[0]! < (piece.bend === undefined ? 0.01 : 1)) continue;
    const [start, stop] = back ? [ends[1]!, ends[0]!] : [ends[0]!, ends[1]!];
    const way = piece.right ? 1 : -1;
    if (piece.bend === undefined) {
      context.lineTo(piece.x + way * start, piece.y - way * side);
      context.lineTo(piece.x + way * stop, piece.y - way * side);
    } else {
      const { bend } = piece;
      const angle = (length: number) => -Math.PI / 2 + (way * length) / bend;
      context.arc(
        piece.x,
        piece.y,
        bend + way * side,
        angle(start),
        angle(stop),
        piece.right === back,
      );
    }
  }
}

function inset({ pieces, corner, gap }: Thread, at: number, side: number, room: number) {
  const { bend, right } = pieces.find(({ to }) => at < to) ?? pieces.at(-1)!;
  const stretch = bend === undefined ? 1 : bend / (bend + (right ? side : -side));
  return Math.min((corner + gap / 2) * stretch, room * 0.46);
}

export function paintThread(
  context: CanvasRenderingContext2D,
  thread: Thread,
  ratio: number,
  at: number,
  pointed: number | null,
) {
  const { thick, corner, gap } = thread;
  const side = thick / 2 - corner;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, thread.w, thread.h);
  context.lineWidth = corner * 2;
  context.lineJoin = "round";
  for (const [tone, colors] of TONES.entries()) {
    for (const [faded, color] of colors.entries()) {
      context.beginPath();
      for (const { day, from, to } of thread.blocks) {
        if (from >= at) break;
        const end = Math.min(to, at);
        const room = end - from;
        if (room < corner * 2 + gap) continue;
        if (day % 2 !== tone || Number(pointed !== null && pointed !== day) !== faded) continue;
        const ends = (offset: number) =>
          [
            from + inset(thread, from, offset, room),
            end - inset(thread, end, offset, room),
          ] as const;
        const { x, y } = placeAt(thread, ends(side)[0], side);
        context.moveTo(x, y);
        trace(context, thread, ends(side), side, false);
        trace(context, thread, ends(-side), -side, true);
        context.closePath();
      }
      context.fillStyle = color;
      context.strokeStyle = color;
      context.fill();
      context.stroke();
    }
  }
}

function placeAt({ pieces }: Thread, at: number, side = 0) {
  const piece = pieces.find(({ to }) => at < to) ?? pieces.at(-1)!;
  const way = piece.right ? 1 : -1;
  if (piece.bend === undefined) {
    return { x: piece.x + way * (at - piece.from), y: piece.y - way * side };
  }
  const angle = -Math.PI / 2 + (way * (at - piece.from)) / piece.bend;
  const far = piece.bend + way * side;
  return { x: piece.x + Math.cos(angle) * far, y: piece.y + Math.sin(angle) * far };
}

export function blockAt(thread: Thread, x: number, y: number) {
  let nearest: { day: number; x: number; y: number } | null = null;
  let far = thread.thick;
  for (const { day, from, to } of thread.blocks) {
    const middle = placeAt(thread, (from + to) / 2);
    const away = Math.hypot(middle.x - x, middle.y - y);
    if (away >= far) continue;
    far = away;
    nearest = { day, ...middle };
  }
  return nearest;
}
