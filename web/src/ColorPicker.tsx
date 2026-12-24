import type { CSSProperties } from "react";
import { CALENDAR_COLORS } from "./api.ts";
import { t, type MessageKey } from "./i18n.ts";

/** The names of Calendar's colors, in `CALENDAR_COLORS` order. */
const NAMES = ["terracotta", "sage", "honey", "denim", "plum", "rose", "teal", "olive"] as const;

/** A color's name for people: one of Calendar's by name, any other by its code. */
export function colorName(color: string): string {
  const i = CALENDAR_COLORS.indexOf(color.toLowerCase());
  return i >= 0 ? t(`color.${NAMES[i]}` as MessageKey) : t("color.custom", { color });
}

/** Round swatches to pick a calendar's color from (a color not among them is offered first). */
export function ColorPicker({ legend, value, onChange }: { legend: string; value: string; onChange(color: string): void }) {
  const colors = CALENDAR_COLORS.includes(value.toLowerCase()) ? CALENDAR_COLORS : [value, ...CALENDAR_COLORS];
  return (
    <fieldset className="colors">
      <legend>{legend}</legend>
      {colors.map((c) => (
        <input
          key={c}
          type="radio"
          name="color"
          value={c}
          aria-label={colorName(c)}
          title={colorName(c)}
          checked={value.toLowerCase() === c}
          onChange={() => onChange(c)}
          style={{ "--c": c } as CSSProperties}
        />
      ))}
    </fieldset>
  );
}
