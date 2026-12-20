import type { FeatureCollection, LineString } from "geojson";
import maplibregl from "maplibre-gl";
import type { RoutePoint, RouteVisit } from "./route";

type Coordinates = NonNullable<RoutePoint["coordinates"]>;

type NumberedRoutePoint = RoutePoint & Partial<Pick<RouteVisit, "checkIn" | "checkOut">> & { number: number };

export type RoutePinGroup = {
  coordinates: Coordinates;
  visits: NumberedRoutePoint[];
};

export function routePosition(position: RoutePoint["coordinates"]): Coordinates | null {
  if (!position) return null;
  const [lng, lat] = position;
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90) {
    return null;
  }

  const mercatorLimit = 85.051129;
  return [lng === 180 ? -180 : lng, Math.max(-mercatorLimit, Math.min(mercatorLimit, lat))];
}

export function groupRouteVisits(visits: NumberedRoutePoint[]): RoutePinGroup[] {
  const groups = new Map<string, RoutePinGroup>();
  for (const visit of visits) {
    const coordinates = routePosition(visit.coordinates);
    if (!coordinates) continue;

    const key = coordinates.join(",");
    const group = groups.get(key);
    if (group) group.visits.push(visit);
    else groups.set(key, { coordinates, visits: [visit] });
  }
  return [...groups.values()];
}

/** Use the closest world copy so a leg can cross the antimeridian. */
export function longitudeNear(lng: number, reference: number): number {
  return lng + 360 * Math.round((reference - lng) / 360);
}

function routeCurve(from: Coordinates, to: Coordinates): Coordinates[] {
  const destination: Coordinates = [longitudeNear(to[0], from[0]), to[1]];
  const start = maplibregl.MercatorCoordinate.fromLngLat(from);
  const end = maplibregl.MercatorCoordinate.fromLngLat(destination);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const controlX = (start.x + end.x) / 2 - dy * 0.18;
  const controlY = Math.max(0, Math.min(1, (start.y + end.y) / 2 + dx * 0.18));

  return Array.from({ length: 25 }, (_, index) => {
    if (index === 0) return from;
    if (index === 24) return destination;
    const t = index / 24;
    const u = 1 - t;
    const point = new maplibregl.MercatorCoordinate(
      u * u * start.x + 2 * u * t * controlX + t * t * end.x,
      u * u * start.y + 2 * u * t * controlY + t * t * end.y,
    ).toLngLat();
    return [point.lng, point.lat];
  });
}

export function routeLines(points: RoutePoint[]): FeatureCollection<LineString> {
  const features: FeatureCollection<LineString>["features"] = [];
  let previous: Coordinates | null = null;
  for (const point of points) {
    const current = routePosition(point.coordinates);
    if (current && previous && (previous[0] !== current[0] || previous[1] !== current[1])) {
      features.push({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: routeCurve(previous, current) },
      });
    }
    previous = current;
  }
  return { type: "FeatureCollection", features };
}

export function routeBounds(groups: RoutePinGroup[]): [Coordinates, Coordinates] | null {
  if (groups.length === 0) return null;

  const longitudes = groups.map(({ coordinates: [lng] }) => lng).sort((a, b) => a - b);
  let west = longitudes[0];
  let east = west;
  let largestGap = -1;

  // The smallest containing interval is the complement of the largest gap.
  longitudes.forEach((lng, index) => {
    const next = longitudes[index + 1] ?? longitudes[0] + 360;
    if (next - lng > largestGap) {
      largestGap = next - lng;
      west = longitudes[(index + 1) % longitudes.length];
      east = lng < west ? lng + 360 : lng;
    }
  });

  let south = 90;
  let north = -90;
  for (const { coordinates: [, lat] } of groups) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [[west, south], [east, north]];
}
