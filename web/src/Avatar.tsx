/** Warm tones a person's initial sits on, picked by their name so it stays the same everywhere. */
const TONES = ["#c4553b", "#5b8e7d", "#d0913a", "#4a6fa5", "#9b6a9c", "#c97585", "#3f8f9b", "#7d8a4e"];

function toneOf(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return TONES[h % TONES.length]!;
}

/** A household member's initial in a colored circle. Decorative: their name is always written beside it. */
export function Avatar({ name, size }: { name: string; size?: "small" | "large" }) {
  return (
    <span className={size ? `avatar ${size}` : "avatar"} style={{ "--av": toneOf(name) } as React.CSSProperties} aria-hidden="true">
      {[...name][0] ?? "?"}
    </span>
  );
}
