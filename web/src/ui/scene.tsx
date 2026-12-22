/** The rider on their way, for the pages that have nothing else to show yet. The same pictures as on the map. */
const ROAD = "M46 92 C150 6 350 6 474 92";

export function Scene() {
  return (
    <svg className="scene" viewBox="0 0 520 112" aria-hidden>
      <path d={ROAD} fill="none" stroke="#1d1a16" strokeWidth="4" strokeLinecap="round" strokeDasharray="0 12" />
      <image href="/map/restaurant.svg" x="24" y="34" width="46" height="58" />
      <image href="/map/home.svg" x="452" y="34" width="46" height="58" />
      <image className="ride" href="/map/rider.svg" x="-33" y="-46" width="66" height="66" style={{ offsetPath: `path("${ROAD}")` }} />
    </svg>
  );
}
