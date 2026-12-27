/**
 * A quiet street map in the colours of the page: warm off-white land, white roads, clover parks.
 * Shops, bus stops and house icons are hidden, so that the rider, the road and the two pins are
 * the only things that stand out. Street and area names stay, because they answer "how far is it?".
 */
const paint = (featureType: string, elementType: string, color: string) => ({
  featureType,
  elementType,
  stylers: [{ color }],
});
const hide = (featureType: string, elementType = "all") => ({
  featureType,
  elementType,
  stylers: [{ visibility: "off" }],
});

export const MAP_STYLE: google.maps.MapTypeStyle[] = [
  paint("all", "geometry", "#f5efe2"),
  paint("all", "labels.text.fill", "#5d6b62"),
  paint("all", "labels.text.stroke", "#fffdf8"),
  hide("all", "labels.icon"),
  hide("poi"),
  hide("transit"),
  { featureType: "poi.park", elementType: "geometry", stylers: [{ visibility: "on" }, { color: "#d3e8d2" }] },
  paint("landscape.natural", "geometry", "#ecefdd"),
  paint("water", "geometry", "#c3dde2"),
  paint("road", "geometry.fill", "#ffffff"),
  paint("road", "geometry.stroke", "#e6dcc8"),
  paint("road.highway", "geometry.fill", "#f8e6bd"),
  paint("road.highway", "geometry.stroke", "#e6cf9a"),
];
