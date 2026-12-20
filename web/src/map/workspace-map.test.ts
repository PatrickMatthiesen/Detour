import { describe, expect, it } from "vitest";
import { LngLat, Point, type LngLatLike } from "maplibre-gl";
import type { DayStop, RouteVisit } from "../plan/route";
import { browseRouteLevel, levelAfterZoom, workspaceBoundsVisible, workspaceFit } from "./workspace-map";

const visit: RouteVisit = {
  id: "tokyo",
  name: "Tokyo",
  coordinates: [139.7, 35.68],
  checkIn: "2026-10-01",
  checkOut: "2026-10-04",
  accommodation: "",
};
const stop: DayStop = {
  id: "museum",
  name: "Museum",
  activity: { id: "museum", date: "2026-10-01", title: "Museum", placeId: "museum-place" },
  coordinates: [139.78, 35.72],
};

function fitContext(overrides: Partial<Parameters<typeof workspaceFit>[0]> = {}): Parameters<typeof workspaceFit>[0] {
  return { level: "day", city: "Tokyo", visits: [visit], stops: [stop], visitId: visit.id, ...overrides };
}

describe("workspace map zoom", () => {
  it.each([
    ["trip", 8.0, 8.4, "trip"],
    ["trip", 8.4, 8.5, "city"],
    ["city", 8.6, 8.4, "city"],
    ["city", 7.6, 7.5, "trip"],
    ["city", 12.4, 12.5, "day"],
    ["day", 12.6, 12.4, "day"],
    ["day", 11.6, 11.5, "city"],
    ["trip", 7, 13, "day"],
    ["day", 13, 7, "trip"],
  ] as const)("moves from %s at zoom %s to %s as %s", (level, previous, zoom, expected) => {
    expect(levelAfterZoom(level, previous, zoom)).toBe(expected);
  });

  it("keeps an explicitly fitted level until zoom moves in the direction of a new level", () => {
    expect(levelAfterZoom("day", 7.1, 7.3)).toBe("day");
    expect(levelAfterZoom("trip", 9.2, 9.0)).toBe("trip");
    expect(levelAfterZoom("city", 7.3, 7.3)).toBe("city");
  });

  it("switches the Places route between visits and stops with overlapping zoom ranges", () => {
    expect(browseRouteLevel("trip", 8.2)).toBe("trip");
    expect(browseRouteLevel("city", 8.2)).toBe("city");
    expect(browseRouteLevel("trip", 12)).toBe("city");
    expect(browseRouteLevel("city", 7.5)).toBe("trip");
  });
});

describe("workspace map fits", () => {
  it("fits trip visits and city context, then narrows to stops for Day", () => {
    expect(workspaceFit(fitContext({ level: "trip" }), [])).toEqual({ bounds: [visit.coordinates, visit.coordinates], maxZoom: 7.5 });
    expect(workspaceFit(fitContext({ level: "city" }), [])).toEqual({ bounds: [visit.coordinates, stop.coordinates], maxZoom: 10 });
    expect(workspaceFit(fitContext(), [])).toEqual({ bounds: [stop.coordinates, stop.coordinates], maxZoom: 14 });
  });

  it("falls back to the city center for ungeocoded stops", () => {
    expect(workspaceFit(fitContext({ stops: [{ ...stop, coordinates: null }] }), [])).toEqual({
      bounds: [visit.coordinates, visit.coordinates], maxZoom: 10,
    });
  });

  it("uses mapped visits if the day has no mapped stops or city", () => {
    const context = fitContext({ stops: [], city: "Unknown city", visitId: null });
    expect(workspaceFit(context, [])).toEqual({ bounds: [visit.coordinates, visit.coordinates], maxZoom: 7.5 });
    expect(workspaceFit({ ...context, visits: [] }, []).bounds).toBeNull();
  });
});

describe("workspace bounds visibility", () => {
  it("checks all four corners in the projected viewport", () => {
    const map = {
      getCenter: () => new LngLat(0, 0),
      project: (position: LngLatLike) => {
        const { lng, lat } = LngLat.convert(position);
        return new Point(50 + lng + lat, 50 + lng - lat);
      },
    };
    expect(workspaceBoundsVisible(map, [[-20, -20], [20, 20]], 100, 100)).toBe(true);
    expect(workspaceBoundsVisible(map, [[-20, -20], [20, 20]], 100, 80)).toBe(false);
  });

  it("projects antimeridian bounds in the world copy nearest the map center", () => {
    const map = {
      getCenter: () => new LngLat(-180, 0),
      project: (position: LngLatLike) => {
        const { lng, lat } = LngLat.convert(position);
        return new Point(50 + (lng + 180) * 10, 50 - lat * 10);
      },
    };
    expect(workspaceBoundsVisible(map, [[179, -1], [181, 1]], 100, 100)).toBe(true);
  });
});
