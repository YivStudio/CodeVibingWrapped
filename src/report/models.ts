import catalog from "../../assets/models.json" with { type: "json" };
import type { WrappedFamily, WrappedModel } from "./types.ts";

/** The UTC hour each model came out. */
export const LAUNCHED: Readonly<Record<string, string>> = catalog.launched;

const NAMES = new Map(
  catalog.models.flatMap((model) =>
    [model.slug, ...("aliases" in model ? (model.aliases ?? []) : [])].map(
      (id) => [id, model.name] as const,
    ),
  ),
);

/** Tools that run models under ids of their own, which mean nothing to a reader. */
const TOOL_NAMES: Readonly<Record<string, string>> = {
  cursor: "Grok Build",
  grok: "Grok Build",
  kiro: "Kiro",
  muse: "Muse Code",
};

const TOOL_FAMILY: Readonly<Record<string, WrappedFamily>> = {
  claudeAgent: "claude",
  codex: "codex",
  antigravity: "gemini",
  cursor: "cursor",
  grok: "cursor",
  opencode: "opencode",
  kiro: "kiro",
  muse: "muse",
  pi: "pi",
  fx: "fx",
};

export function familyOf(tool: string, id: string): WrappedFamily {
  if (/claude/iu.test(id)) return "claude";
  if (/gemini/iu.test(id)) return "gemini";
  if (/gpt|codex/iu.test(id)) return "codex";
  if (/grok/iu.test(id)) return "cursor";
  if (/muse/iu.test(id)) return "muse";
  return TOOL_FAMILY[tool] ?? "other";
}

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** Names a lab's model from its id alone, such as one from early in the year. */
function nameFromId(id: string): string | null {
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/u.exec(id);
  if (claude) {
    const [, line, major, minor] = claude;
    return `${capitalize(line!)} ${major}${minor === undefined ? "" : `.${minor}`}`;
  }
  const older = /^claude-(\d+)-(\d+)-([a-z]+)$/u.exec(id);
  if (older) return `${capitalize(older[3]!)} ${older[1]}.${older[2]}`;
  const lab = /^(gpt|gemini)-(\d+(?:\.\d+)?)((?:-[a-z]+)*)$/u.exec(id);
  if (!lab) return null;
  const words = lab[3]!.split("-").filter(Boolean).map(capitalize).join(" ");
  const name = lab[1] === "gpt" ? `GPT-${lab[2]}` : `Gemini ${lab[2]}`;
  return words.length === 0 ? name : `${name} ${words}`;
}

/** "Claude Opus 5.5" and "Gemini 3.8 Flash (High)" are "Opus 5.5" and "Gemini 3.8 Flash" here. */
const shorten = (name: string) =>
  name
    .replace(/^Claude /u, "")
    .replace(/ \((?:Minimal|Low|Medium|High|Max)\)$/u, "")
    .replace(
      /^(GPT-[\d.]+)((?:-[A-Z][a-z]+)+)$/u,
      (_, version: string, rest: string) => version + rest.replaceAll("-", " "),
    );

const known = new Map<string, WrappedModel | null>();

/** The model behind an id in a tool's history. Null for one that has no public name. */
export function modelOf(tool: string, id: string | null): WrappedModel | null {
  if (!id) return null;
  const key = `${tool}\n${id}`;
  const hit = known.get(key);
  if (hit !== undefined) return hit;
  const leaf = id
    .slice(id.lastIndexOf("/") + 1)
    .replace(/\[.*$/u, "")
    .replace(/[-@]\d{8}$/u, "");
  const plain = leaf.replace(
    /-(?:extra-low|minimal|low|medium|high|xhigh|max|tiered|thinking)$/u,
    "",
  );
  const listed = NAMES.get(id) ?? NAMES.get(leaf) ?? NAMES.get(plain);
  const name =
    listed === undefined ? (nameFromId(plain) ?? TOOL_NAMES[tool] ?? null) : shorten(listed);
  const model = name === null ? null : { name, family: familyOf(tool, id) };
  known.set(key, model);
  return model;
}
