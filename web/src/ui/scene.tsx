/**
 * The twig, the one motif of the design. Here it is the road the rider takes, for the pages that
 * have nothing else to show yet. The rider and both pins are the same pictures as on the map.
 */
type XY = readonly [number, number];
const BRANCH: readonly [XY, XY, XY, XY] = [
  [46, 92],
  [150, 34],
  [350, 34],
  [474, 92],
];
const ROAD = `M${BRANCH[0]} C${BRANCH[1]} ${BRANCH[2]} ${BRANCH[3]}`;
const LEAF = "M0 0 C2 -8 12 -12 23 -8 C20 3 10 7 0 0 Z";

/** Where the branch is at `t`, from 0 to 1, and the way it points there: the leaves have to follow it. */
function along(t: number) {
  const [a, b, c, d] = BRANCH;
  const u = 1 - t;
  const at = (i: 0 | 1) => u ** 3 * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t ** 3 * d[i];
  const slope = (i: 0 | 1) => u * u * (b[i] - a[i]) + 2 * u * t * (c[i] - b[i]) + t * t * (d[i] - c[i]);
  return { x: at(0), y: at(1), angle: (Math.atan2(slope(1), slope(0)) * 180) / Math.PI };
}

// Above and below in turn, as on a real twig. None above where the rider stops.
const LEAVES = [
  [0.13, 1],
  [0.2, -1],
  [0.29, 1],
  [0.37, -1],
  [0.46, 1],
  [0.6, 1],
  [0.74, 1],
  [0.8, -1],
  [0.88, 1],
] as const;

export function Scene() {
  return (
    <svg className="scene" viewBox="0 -12 520 132" aria-hidden>
      <path d={ROAD} fill="none" stroke="#4f331c" strokeWidth="6.5" strokeLinecap="round" />
      <path d={ROAD} fill="none" stroke="#7d5533" strokeWidth="4.5" strokeLinecap="round" />
      <path
        d={ROAD}
        transform="translate(0 -1.2)"
        fill="none"
        stroke="#a67c52"
        strokeWidth="1"
        strokeLinecap="round"
        strokeDasharray="26 7 12 5"
      />
      {LEAVES.map(([t, side]) => {
        const { x, y, angle } = along(t);
        const place = `translate(${x.toFixed(1)} ${y.toFixed(1)})`;
        const turn = `rotate(${(angle + side * 58).toFixed(1)}) scale(1 ${side})`;
        return (
          <g key={t} transform={`${place} ${turn}`}>
            <path
              className="leaf"
              d={LEAF}
              fill={side > 0 ? "#0b7a43" : "#4fae73"}
              style={{ animationDelay: `${(t * 1.6).toFixed(2)}s` }}
            />
          </g>
        );
      })}
      <image href="/map/restaurant.svg" x="24" y="34" width="46" height="58" />
      <image href="/map/home.svg" x="452" y="34" width="46" height="58" />
      <image
        className="ride"
        href="/map/rider.svg"
        x="-33"
        y="-60"
        width="66"
        height="66"
        style={{ offsetPath: `path("${ROAD}")` }}
      />
    </svg>
  );
}

/** A small twig that keeps opening its leaves while Genie thinks. */
export function Sprig() {
  return (
    <svg viewBox="0 0 54 42" aria-hidden>
      <path d="M3 34 C18 34 34 30 50 16" fill="none" stroke="#7d5533" strokeWidth="3" strokeLinecap="round" />
      {[
        [14, 33.5, -50, 1],
        [24, 31.3, 25, 1],
        [33, 27.7, -65, 1],
        [49, 17, -30, 1.1],
      ].map(([x, y, angle, size], i) => (
        <g key={x} transform={`translate(${x} ${y}) rotate(${angle}) scale(${size! * 0.75})`}>
          <path
            className="leaf"
            d={LEAF}
            fill={i % 2 ? "#4fae73" : "#0b7a43"}
            style={{ animationDelay: `${i * 0.18}s` }}
          />
        </g>
      ))}
    </svg>
  );
}
