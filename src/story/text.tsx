import type { ReactNode } from "react";

/* The story is in English only. These mark its sentences, so a translation could take their place. */

interface Children {
  readonly children?: ReactNode;
}

export const T = ({ children }: Children) => <>{children}</>;
export const Var = ({ children }: Children) => <>{children}</>;

export const useLocale = () => "en";

export function Num({
  children,
  options,
}: {
  readonly children: number;
  readonly options?: Intl.NumberFormatOptions;
}) {
  return <>{children.toLocaleString("en", options)}</>;
}

export const Plural = ({
  n,
  one,
  children,
}: Children & { readonly n: number; readonly one: ReactNode }) => <>{n === 1 ? one : children}</>;

type Value = string | number | Readonly<Record<string, string | number>>;

const join = (strings: TemplateStringsArray, ...values: ReadonlyArray<Value>) =>
  strings.reduce((text, piece, index) => {
    const value = values[index - 1]!;
    return `${text}${typeof value === "object" ? Object.values(value)[0] : value}${piece}`;
  });

/** A sentence with `${{ name: value }}` for each value in it. */
export const part = join;
export const useGT = () => join;

export const plural = (
  { count }: { readonly count: number },
  { one, other }: { readonly one: string; readonly other: string },
) => (count === 1 ? one : other);
