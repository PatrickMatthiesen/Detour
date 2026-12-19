import { buildRouteStops } from "../places/route-status";
import type { Activity, Place, TravelLeg, TripSnapshot } from "../types";
import { cityMapCenter } from "./city-location";
import { daySummary } from "./planning";

export type RoutePoint = { id: string; name: string; coordinates: [number, number] | null };
export type RouteVisit = RoutePoint & {
  checkIn: string;
  checkOut: string;
  accommodation: string;
  leg?: TravelLeg;
};
export type DayStop = RoutePoint & { activity: Activity; place?: Place };

type DirectionsMode = "walking" | "transit" | "driving" | "bicycling";

export function routeVisits(snapshot: TripSnapshot): RouteVisit[] {
  const stops = buildRouteStops(snapshot);
  const candidates = stops.map((stop, index) => {
    const next = stops[index + 1];
    const from = stop.city.trim();
    const to = next?.city.trim();
    if (!next || !from || !to || from === to
      || !stop.totalNights || !next.totalNights) return [];

    return snapshot.travelLegs.filter((leg) =>
      leg.from.trim() === from && leg.to.trim() === to
      && (leg.date === stop.checkOut || leg.date === next.checkIn),
    );
  });

  const legMatchCounts = new Map<string, number>();
  for (const leg of candidates.flat()) {
    legMatchCounts.set(leg.id, (legMatchCounts.get(leg.id) ?? 0) + 1);
  }

  return stops.map((stop, index) => {
    const matches = candidates[index];
    const [leg] = matches;
    return {
      id: stop.stayId,
      name: stop.city,
      coordinates: cityMapCenter(stop.city, snapshot.places) ?? null,
      checkIn: stop.checkIn,
      checkOut: stop.checkOut,
      accommodation: stop.detail,
      leg: matches.length === 1 && legMatchCounts.get(leg.id) === 1 ? leg : undefined,
    };
  });
}

function placeCoordinates(place: Place | undefined): RoutePoint["coordinates"] {
  const { latitude, longitude } = place ?? {};
  if (typeof latitude !== "number" || typeof longitude !== "number"
    || !Number.isFinite(latitude) || !Number.isFinite(longitude)
    || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return [longitude, latitude];
}

export function dayStops(snapshot: TripSnapshot, date: string): DayStop[] {
  return daySummary(snapshot, date).activities.map((activity) => {
    const place = snapshot.places.find((candidate) => candidate.id === activity.placeId);
    return {
      id: activity.id,
      name: activity.title?.trim() || place?.name.trim() || "Unlinked activity",
      coordinates: placeCoordinates(place),
      activity,
      place,
    };
  });
}

export function canMoveStop(current: Activity, adjacent?: Activity): boolean {
  return Boolean(adjacent && !current.startTime?.trim());
}

export function moveDayStop(snapshot: TripSnapshot, date: string, id: string, direction: -1 | 1): TripSnapshot {
  const { activities } = daySummary(snapshot, date);
  const index = activities.findIndex((activity) => activity.id === id);
  if (index === -1) return snapshot;

  const current = activities[index];
  const adjacent = activities[index + direction];
  if (!canMoveStop(current, adjacent)) return snapshot;

  const updated = [...snapshot.activities];
  updated[snapshot.activities.indexOf(current)] = adjacent;
  updated[snapshot.activities.indexOf(adjacent)] = current;
  return { ...snapshot, activities: updated };
}

export function directionsUrl(from: string | null, to: string, mode?: DirectionsMode): string {
  const params = new URLSearchParams({ api: "1", destination: to });
  if (mode) params.set("travelmode", mode);
  if (from !== null) params.set("origin", from);
  return `https://www.google.com/maps/dir/?${params}`;
}

export function placeEndpoint(place: Place): string {
  const coordinates = placeCoordinates(place);
  if (coordinates) {
    const [longitude, latitude] = coordinates;
    return `${latitude},${longitude}`;
  }
  return [place.name.trim(), place.city.trim()].filter(Boolean).join(", ");
}

export function journeyMode(mode?: string | null): DirectionsMode | undefined {
  switch (mode?.trim().toLowerCase()) {
    case "walk":
    case "walking":
      return "walking";
    case "car":
    case "driving":
    case "taxi":
      return "driving";
    case "bike":
    case "bicycle":
    case "cycling":
    case "bicycling":
      return "bicycling";
    case "transit":
    case "train":
    case "rail":
    case "shinkansen":
    case "bus":
    case "subway":
    case "metro":
    case "tram":
    case "ferry":
      return "transit";
    default:
      return undefined;
  }
}
