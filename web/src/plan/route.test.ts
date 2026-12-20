import { describe, expect, it } from "vitest";
import type { Activity, Place, Stay, TravelLeg, TripSnapshot } from "../types";
import { dayStops, directionsUrl, journeyMode, moveDayStop, placeEndpoint, routeVisits } from "./route";

const date = "2026-10-04";
const nextDate = "2026-10-05";

function snapshot(overrides: Partial<TripSnapshot>): TripSnapshot {
  return {
    version: 1,
    trip: { id: "trip", name: "Japan", startDate: "2026-10-01", endDate: "2026-10-31" },
    places: [],
    stays: [],
    travelLegs: [],
    activities: [],
    bookings: [],
    tasks: [],
    packingItems: [],
    ...overrides,
  };
}

function stay(id: string, city: string, checkIn: string, checkOut: string, status?: string): Stay {
  return { id, city, checkIn, checkOut, status };
}

function activity(id: string, overrides: Partial<Activity> = {}): Activity {
  return { id, date, placeId: null, ...overrides };
}

const museum: Place = { id: "museum", name: "Museum", city: "Tokyo", longitude: 139.7, latitude: 35.6 };

describe("routeVisits", () => {
  it("uses the first stay ID for each visit and keeps repeated and unknown cities in route order", () => {
    const visits = routeVisits(snapshot({
      stays: [
        stay("return", "Tokyo", "2026-10-09", "2026-10-11"),
        stay("extension", "Tokyo", "2026-10-03", date),
        stay("first", " Tokyo ", "2026-10-01", "2026-10-03"),
        stay("cancelled", "Osaka", date, nextDate, " Cancelled "),
        stay("canceled", "Himeji", date, nextDate, "CANCELED"),
        stay("unknown", "Unknown city", nextDate, "2026-10-09"),
      ],
    }));

    expect(visits.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: "first", name: "Tokyo" },
      { id: "unknown", name: "Unknown city" },
      { id: "return", name: "Tokyo" },
    ]);
    expect(visits[0]).toMatchObject({
      checkIn: "2026-10-01",
      checkOut: date,
      coordinates: [expect.any(Number), expect.any(Number)],
    });
    expect(visits[1].coordinates).toBeNull();
    expect(visits[2].coordinates).toEqual(visits[0].coordinates);
  });

  const stays = [
    stay("tokyo", "Tokyo", "2026-10-01", date),
    stay("kyoto", "Kyoto", nextDate, "2026-10-07"),
    stay("return", "Tokyo", "2026-10-07", "2026-10-10"),
  ];
  const outbound: TravelLeg = { id: "outbound", from: " Tokyo ", to: " Kyoto ", date };

  it.each([date, nextDate])("attaches a unique outbound leg dated %s", (legDate) => {
    const leg = { ...outbound, date: legDate };
    const visits = routeVisits(snapshot({
      stays,
      travelLegs: [
        leg,
        { id: "reverse", from: "Kyoto", to: "Tokyo", date: legDate },
        { id: "wrong-date", from: "Tokyo", to: "Kyoto", date: "2026-10-06" },
        { id: "partial-endpoint", from: "Tokyo Station", to: "Kyoto", date: legDate },
      ],
    }));

    expect(visits.map((visit) => visit.leg)).toEqual([leg, undefined, undefined]);
  });

  it("leaves a transfer ambiguous when both dates match different legs", () => {
    const visits = routeVisits(snapshot({
      stays,
      travelLegs: [outbound, { ...outbound, id: "alternative", date: nextDate }],
    }));
    expect(visits.every((visit) => visit.leg === undefined)).toBe(true);
  });

  it("does not reuse a leg when overlapping visits share the same transfer date", () => {
    const visits = routeVisits(snapshot({
      stays: [
        stay("one", "Tokyo", "2026-10-01", nextDate),
        stay("two", "Kyoto", "2026-10-02", "2026-10-07"),
        stay("three", "Tokyo", "2026-10-03", nextDate),
        stay("four", "Kyoto", date, "2026-10-07"),
      ],
      travelLegs: [{ ...outbound, date: nextDate }],
    }));
    expect(visits.every((visit) => visit.leg === undefined)).toBe(true);
  });

  it("does not attach a leg using an impossible stay date", () => {
    const visits = routeVisits(snapshot({
      stays: [stay("one", "Tokyo", "2026-02-20", "2026-02-30"), stays[1]],
      travelLegs: [{ ...outbound, date: "2026-02-30" }],
    }));
    expect(visits[0].leg).toBeUndefined();
  });
});

describe("dayStops", () => {
  it("keeps day summary order and rows without a geocoded place", () => {
    const invalid = { ...museum, id: "invalid", latitude: 91 };
    const unmapped = { ...museum, id: "unmapped", longitude: null };
    const outlined = activity("outlined", { placeId: museum.id, title: " Museum visit " });
    const trip = snapshot({
      places: [museum, invalid, unmapped],
      activities: [
        activity("missing", { placeId: "deleted", title: "Find lunch", startTime: "14:00" }),
        outlined,
        activity("cancelled", { status: " CANCELED " }),
        activity("unmapped", { placeId: unmapped.id }),
        activity("invalid", { placeId: invalid.id }),
        activity("bare"),
        activity("tomorrow", { date: nextDate }),
      ],
    });

    const stops = dayStops(trip, date);
    expect(stops.map(({ id, name, coordinates }) => ({ id, name, coordinates }))).toEqual([
      { id: "missing", name: "Find lunch", coordinates: null },
      { id: "outlined", name: "Museum visit", coordinates: [139.7, 35.6] },
      { id: "unmapped", name: "Museum", coordinates: null },
      { id: "invalid", name: "Museum", coordinates: null },
      { id: "bare", name: "Unlinked activity", coordinates: null },
    ]);
    expect(stops[0].place).toBeUndefined();
    expect(stops[1].place).toBe(museum);
    expect(stops[1].activity).toBe(outlined);
    expect(dayStops(trip, "2026-10-06")).toEqual([]);
  });
});

describe("moveDayStop", () => {
  const first = activity("first", { startTime: " " });
  const second = activity("second");
  const cancelled = activity("cancelled", { status: " Cancelled ", startTime: "09:30" });
  const tomorrow = activity("tomorrow", { date: nextDate, startTime: "10:00" });
  const museum = activity("museum", { startTime: "12:00" });
  const breakfast = activity("breakfast");
  const dinner = activity("dinner", { startTime: "18:00" });
  const trip = snapshot({ activities: [first, cancelled, tomorrow, second, museum, breakfast, dinner] });

  it("swaps adjacent flexible stops in either direction and preserves other array positions", () => {
    const moved = moveDayStop(trip, date, first.id, 1);
    expect(moved.activities).toEqual([second, cancelled, tomorrow, first, museum, breakfast, dinner]);
    expect(dayStops(moved, date).map((stop) => stop.id)).toEqual(["second", "first", "museum", "breakfast", "dinner"]);
    expect(moveDayStop(moved, date, first.id, -1)).toEqual(trip);
    expect(trip.activities).toEqual([first, cancelled, tomorrow, second, museum, breakfast, dinner]);
  });

  it("moves an untimed stop across a timed neighbor and preserves timed order and start times", () => {
    const moved = moveDayStop(trip, date, breakfast.id, -1);
    expect(dayStops(moved, date).map(({ id, activity }) => [id, activity.startTime])).toEqual([
      ["first", " "], ["second", undefined], ["breakfast", undefined], ["museum", "12:00"], ["dinner", "18:00"],
    ]);
    expect(moved.activities[1]).toBe(cancelled);
    expect(moved.activities[2]).toBe(tomorrow);
    expect(moveDayStop(moved, date, breakfast.id, 1)).toEqual(trip);
  });

  it("swaps two timed stops without changing their schedules or other array positions", () => {
    const afternoon = activity("afternoon", { startTime: "15:00", durationMinutes: 45 });
    const morning = activity("morning", { startTime: "09:00", durationMinutes: 20 });
    const scheduled = snapshot({ activities: [afternoon, cancelled, tomorrow, morning] });

    expect(dayStops(scheduled, date).map(stop => stop.id)).toEqual([afternoon.id, morning.id]);
    const moved = moveDayStop(scheduled, date, morning.id, -1);
    expect(moved.activities).toEqual([morning, cancelled, tomorrow, afternoon]);
    expect(dayStops(moved, date).map(stop => stop.activity)).toEqual([morning, afternoon]);
    expect(moveDayStop(moved, date, morning.id, 1)).toEqual(scheduled);
  });

  it("preserves the original snapshot at boundaries and for absent stops", () => {
    expect(moveDayStop(trip, date, first.id, -1)).toBe(trip);
    expect(moveDayStop(trip, date, dinner.id, 1)).toBe(trip);
    expect(moveDayStop(trip, date, tomorrow.id, -1)).toBe(trip);
    expect(moveDayStop(trip, date, cancelled.id, 1)).toBe(trip);
  });
});

describe("Google Maps directions", () => {
  it("encodes endpoint text and omits the origin for directions from the current location", () => {
    const origin = "35.6,139.7";
    const destination = "A&B + 雨 #2?, Tokyo";
    const url = new URL(directionsUrl(origin, destination, "walking"));

    expect(url.origin + url.pathname).toBe("https://www.google.com/maps/dir/");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      api: "1",
      origin,
      destination,
      travelmode: "walking",
    });
    expect(url.hash).toBe("");
    expect(url.search).toContain("%26");
    expect(url.search).toContain("%2B");
    expect(new URL(directionsUrl(null, destination, "transit")).searchParams.has("origin")).toBe(false);
  });

  it("uses latitude first and falls back to the place name and city for invalid coordinates", () => {
    expect(placeEndpoint(museum)).toBe("35.6,139.7");
    expect(placeEndpoint({ ...museum, latitude: 0, longitude: 0 })).toBe("0,0");
    expect(placeEndpoint({ ...museum, latitude: Number.NaN })).toBe("Museum, Tokyo");
    expect(placeEndpoint({ ...museum, longitude: 181 })).toBe("Museum, Tokyo");
    expect(placeEndpoint({ ...museum, longitude: null, city: " " })).toBe("Museum");
  });

  it("omits the travel mode when no mode is supplied", () => {
    const url = new URL(directionsUrl("Tokyo", "Kyoto"));
    expect(Object.fromEntries(url.searchParams)).toEqual({ api: "1", origin: "Tokyo", destination: "Kyoto" });
  });

  it("maps supported modes and leaves blank or unknown modes unset", () => {
    expect(journeyMode()).toBeUndefined();
    expect(journeyMode(null)).toBeUndefined();
    expect(journeyMode(" ")).toBeUndefined();
    expect(journeyMode(" TRAIN ")).toBe("transit");
    expect(journeyMode("walk")).toBe("walking");
    expect(journeyMode("car")).toBe("driving");
    expect(journeyMode("bike")).toBe("bicycling");
    expect(journeyMode("air")).toBeUndefined();
    expect(journeyMode("flight")).toBeUndefined();
    expect(journeyMode("other")).toBeUndefined();
  });
});
