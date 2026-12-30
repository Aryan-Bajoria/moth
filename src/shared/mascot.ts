export type Pose = "rest" | "open" | "lift";

/** One character per pixel; `.` is empty. Every pose is 17 by 12. */
const poses: Record<Pose, string[]> = {
  rest: [
    "....m.......m....",
    ".....m.....m.....",
    "......wwwww......",
    ".....wwwwwww.....",
    "....gwkwwwkwp....",
    "...ggwkwwwkwpp...",
    "..gggwwwwwwwppp..",
    "..gGggwwwwwppPp..",
    ".gggggwwwwwppppp.",
    ".gGgggmmmmmpppPp.",
    ".ggggg.www.ppppp.",
    "..gg...m.m...pp..",
  ],
  open: [
    "....m.......m....",
    ".....m.....m.....",
    ".gg...wwwww...pp.",
    "gggg.wwwwwww.pppp",
    "gGgggwkwwwkwpppPp",
    "gggggwkwwwkwppppp",
    ".ggggwwwwwwwpppp.",
    "..gggwwwwwwwppp..",
    ".ggGg.wwwww.pPpp.",
    ".gggg.mmmmm.pppp.",
    "..gg...www...pp..",
    ".......m.m.......",
  ],
  lift: [
    "gg..m.......m..pp",
    "ggg..m.....m..ppp",
    "gGgg..wwwww..ppPp",
    "gggggwwwwwwwppppp",
    ".ggggwkwwwkwpppp.",
    ".gGggwkwwwkwppPp.",
    "..gggwwwwwwwppp..",
    "....gwwwwwwwp....",
    "......wwwww......",
    "......mmmmm......",
    ".......www.......",
    ".......m.m.......",
  ],
};

export const palette: Record<string, string> = {
  g: "#5fbf83",
  G: "#2f7a4d",
  p: "#a688e8",
  P: "#6a4cae",
  w: "#d6d6d6",
  m: "#8a8a8a",
  k: "#1a1a1a",
};

export const flap: Pose[] = ["open", "lift", "open", "rest"];

interface Pixel {
  x: number;
  y: number;
  width: number;
  color: string;
}

export const size = { width: 17, height: 12 };

/** Horizontal runs of one colour, so an SVG needs far fewer rects than pixels. */
export function pixelRuns(pose: Pose): Pixel[] {
  return poses[pose].flatMap((row, y) =>
    [...row.matchAll(/([^.])\1*/g)].map((run) => ({
      x: run.index,
      y,
      width: run[0].length,
      color: palette[run[1]!]!,
    })),
  );
}

export function toSvg(pose: Pose): string {
  const rects = pixelRuns(pose)
    .map((p) => `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="1" fill="${p.color}"/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size.width} ${size.height}" shape-rendering="crispEdges">${rects}</svg>`;
}

/** Two pixel rows per text row, using half blocks. */
export function toAnsi(pose: Pose): string[] {
  const rows = poses[pose];
  const code = (char: string, layer: 38 | 48) => {
    const value = parseInt(palette[char]!.slice(1), 16);
    return `\x1b[${layer};2;${value >> 16};${(value >> 8) & 255};${value & 255}m`;
  };
  return Array.from({ length: size.height / 2 }, (_, line) =>
    [...rows[line * 2]!]
      .map((top, x) => {
        const bottom = rows[line * 2 + 1]![x]!;
        if (top === "." && bottom === ".") return " ";
        if (top === ".") return `${code(bottom, 38)}▄\x1b[0m`;
        if (bottom === ".") return `${code(top, 38)}▀\x1b[0m`;
        return `${code(top, 38)}${code(bottom, 48)}▀\x1b[0m`;
      })
      .join(""),
  );
}
