import { useEffect, useState } from "preact/hooks";
import { type Pose, flap, pixelRuns, size } from "../shared/mascot.ts";

const frame = 150;
const still = matchMedia("(prefers-reduced-motion: reduce)");

interface Props {
  scale: number;
  pose?: Pose;
  flying?: boolean;
}

export function Moth({ scale, pose = "rest", flying = false }: Props) {
  const [step, setStep] = useState(0);
  const moving = flying && !still.matches;
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => setStep((value) => value + 1), frame);
    return () => clearInterval(timer);
  }, [moving]);
  const shown = moving ? flap[step % flap.length]! : pose;
  return (
    <svg class="moth" width={size.width * scale} height={size.height * scale} viewBox={`0 0 ${size.width} ${size.height}`} shape-rendering="crispEdges" aria-hidden="true">
      {pixelRuns(shown).map(({ x, y, width, color }) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={width} height={1} fill={color} />
      ))}
    </svg>
  );
}
