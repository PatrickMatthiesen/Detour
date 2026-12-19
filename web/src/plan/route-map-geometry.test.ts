import { describe, expect, it } from "vitest";
import { groupRouteVisits, routeBounds, routeLines, routePosition } from "./route-map-geometry";
import type { RoutePoint } from "./route";

const tokyo: RoutePoint = { id: "tokyo", name: "Tokyo", coordinates: [139.69, 35.68] };
const kyoto: RoutePoint = { id: "kyoto", name: "Kyoto", coordinates: [135.77, 35.01] };
const missing: RoutePoint = { id: "missing", name: "Missing", coordinates: null };
const invalid: RoutePoint = { id: "invalid", name: "Invalid", coordinates: [136, NaN] };

function groups(points: RoutePoint[]) {
  return groupRouteVisits(points.map((point, index) => ({ ...point, number: index + 1 })));
}

describe("route map geometry", () => {
  it("keeps independent visit numbers at a shared position and preserves gaps", () => {
    const pins = groups([tokyo, missing, kyoto, invalid, { ...tokyo, id: "tokyo-return" }]);
    expect(pins.map(({ visits }) => visits.map(({ id, number }) => [id, number]))).toEqual([
      [["tokyo", 1], ["tokyo-return", 5]],
      [["kyoto", 3]],
    ]);
  });

  it("curves opposite legs in opposite directions and breaks at unmapped stops", () => {
    const legs = routeLines([tokyo, kyoto, tokyo, missing, kyoto, invalid, tokyo]).features;
    expect(legs).toHaveLength(2);

    const out = legs[0].geometry.coordinates;
    const back = legs[1].geometry.coordinates;
    expect(out[0]).toEqual(tokyo.coordinates);
    expect(out.at(-1)).toEqual(kyoto.coordinates);
    expect(back[0]).toEqual(kyoto.coordinates);
    expect(back.at(-1)).toEqual(tokyo.coordinates);
    expect(out[12][1]).not.toBeCloseTo(back[12][1], 3);
    expect(routeLines([tokyo, tokyo]).features).toEqual([]);
  });

  it("fits and connects near International Date Line coordinates across the shorter arc", () => {
    const east = { ...tokyo, coordinates: [179, 14] } satisfies RoutePoint;
    const west = { ...kyoto, coordinates: [-179, 13] } satisfies RoutePoint;
    expect(routeBounds(groups([east, west]))).toEqual([[179, 13], [181, 14]]);
    const line = routeLines([east, west]).features[0].geometry.coordinates;
    expect(line.at(-1)).toEqual([181, 13]);
    expect(line.every(([lng]) => lng >= 179 && lng <= 181)).toBe(true);
  });

  it("returns bounds for one valid location and handles an entirely unmapped route", () => {
    expect(routeBounds(groups([tokyo, missing]))).toEqual([tokyo.coordinates, tokyo.coordinates]);
    expect(routeBounds(groups([missing, invalid]))).toBeNull();
    expect(routePosition([181, 10])).toBeNull();
    expect(routePosition([34, 91])).toBeNull();
    expect(routePosition([0, 0])).toEqual([0, 0]);
  });
});
