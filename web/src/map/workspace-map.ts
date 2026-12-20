import type { Place } from "../types";
import type { Map } from "maplibre-gl";
import type { TripWorkspace } from "../trip-workspace";
import { cityMapCenter } from "../plan/city-location";
import type { RoutePoint } from "../plan/route";
import { groupRouteVisits, longitudeNear, routeBounds, routePosition } from "../plan/route-map-geometry";

export type MapLevel = TripWorkspace["level"];

export function levelAfterZoom(level: MapLevel, previousZoom: number, zoom: number): MapLevel {
  // An explicit fit can land outside the usual range for a level. Only move
  // toward more detail on zoom in, or toward less detail on zoom out.
  if (zoom > previousZoom) {
    if (zoom >= 12.5) return "day";
    if (zoom >= 8.5 && level === "trip") return "city";
  }
  if (zoom < previousZoom) {
    if (zoom <= 7.5) return "trip";
    if (zoom <= 11.5 && level === "day") return "city";
  }
  return level;
}

export function browseRouteLevel(level: "trip" | "city", zoom: number): "trip" | "city" {
  if (zoom >= 8.5) return "city";
  if (zoom <= 7.5) return "trip";
  return level;
}

export function pointBounds(points: RoutePoint[]) {
  return routeBounds(groupRouteVisits(points.map((point, index) => ({ ...point, number: index + 1 }))));
}

export function workspaceBoundsVisible(
  map: Pick<Map, "getCenter" | "project">,
  [[west, south], [east, north]]: NonNullable<ReturnType<typeof routeBounds>>,
  width: number,
  height: number,
): boolean {
  const midpoint = (west + east) / 2;
  const shift = longitudeNear(midpoint, map.getCenter().lng) - midpoint;
  const corners: [number, number][] = [
    [west + shift, south], [west + shift, north], [east + shift, south], [east + shift, north],
  ];
  return corners.every((corner) => {
    const { x, y } = map.project(corner);
    return x >= 0 && x <= width && y >= 0 && y <= height;
  });
}

export function workspaceFit(
  workspace: Pick<TripWorkspace, "level" | "stops" | "visits" | "city" | "visitId">,
  places: Place[],
) {
  const { level, stops, visits, city, visitId } = workspace;
  const visitBounds = pointBounds(visits);
  const cityCenter = routePosition(cityMapCenter(city, places)
    ?? visits.find(({ id }) => id === visitId)?.coordinates ?? null);
  const centerBounds = cityCenter ? [cityCenter, cityCenter] as [typeof cityCenter, typeof cityCenter] : null;
  if (level === "trip") return { bounds: visitBounds ?? centerBounds, maxZoom: 7.5 };

  const stopBounds = pointBounds(stops);
  if (!stopBounds && !centerBounds) return { bounds: visitBounds, maxZoom: 7.5 };
  return {
    bounds: level === "city" && cityCenter
      ? pointBounds([...stops, { id: "", name: city, coordinates: cityCenter }])
      : stopBounds ?? centerBounds,
    maxZoom: level === "city" || !stopBounds ? 10 : 14,
  };
}
