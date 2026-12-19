// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { TripEditingContext } from "../trip-editing";
import type { TripUpdater } from "../trip-store";
import type { TripSnapshot } from "../types";
import PlanPage from "./PlanPage";
import RouteMap from "./RouteMap";
import RoutePanel from "./RoutePanel";

vi.mock("./RouteMap", () => ({ default: vi.fn(() => null) }));

afterEach(cleanup);

const dates = ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"];
const snapshot: TripSnapshot = {
  version: 1,
  trip: { id: "trip", name: "Trip", startDate: dates[0], endDate: dates[3] },
  stays: [
    { id: "copenhagen", city: "Copenhagen", checkIn: dates[0], checkOut: dates[1] },
    { id: "unknown", city: "Unmapped city", checkIn: dates[1], checkOut: dates[2] },
    { id: "stockholm", city: "Stockholm", checkIn: dates[2], checkOut: dates[3] },
  ],
  travelLegs: [
    { id: "direct", date: dates[1], from: "Copenhagen", to: "Unmapped city", mode: "car", durationMinutes: 45, estimated: true },
    { id: "unmatched", date: dates[2], from: "Unmapped city", to: "Malmö", mode: "train" },
  ],
  places: [
    { id: "pier", name: "Pier", city: "Copenhagen", longitude: 12.59, latitude: 55.68 },
    { id: "park", name: "Park", city: "Stockholm", longitude: 18.06, latitude: 59.33 },
  ],
  activities: [],
  bookings: [],
  tasks: [],
  packingItems: [],
};

function tripPanel(trip = snapshot) {
  const callback = () => {};
  return (
    <RoutePanel
      snapshot={trip}
      dates={dates}
      date={dates[0]}
      onDate={callback}
      onClose={callback}
      onAdd={() => true}
      onRemove={callback}
      onMove={callback}
      onStays={callback}
      onJourney={callback}
    />
  );
}

it("keeps an unmapped city in the numbered route and separates unmatched journeys", () => {
  const html = renderToStaticMarkup(tripPanel());
  const mapProps = vi.mocked(RouteMap).mock.lastCall?.[0];
  expect(mapProps?.points.map(point => point.id)).toEqual(["copenhagen", "unknown", "stockholm"]);
  expect(mapProps?.points[1].coordinates).toBeNull();
  expect(html).toMatch(/route-panel-number" aria-hidden="true">2<\/span><span class="route-panel-item-copy"><strong>Unmapped city/);
  expect(html).toContain("City location missing");
  expect(html).toContain("Edit journey from Copenhagen to Unmapped city, 20 Dec · car · 45 min · estimated");
  expect(html).toContain("travelmode=driving");
  expect(html).toContain("No direct journey matched");
  expect(html).toContain("Journeys without a matching connection");
  expect(html).toContain("Unmapped city to Malmö");
  expect(html).toContain("Google Maps, transit directions from Unmapped city to Malmö");
  expect(html).toContain('target="_blank" rel="noreferrer"');
});

it("offers generic directions when a city connection has no matching journey or a journey has no mode", () => {
  render(tripPanel({
    ...snapshot,
    travelLegs: snapshot.travelLegs.map(leg => ({ ...leg, mode: " " })),
  }));

  for (const [from, to] of [["Copenhagen", "Unmapped city"], ["Unmapped city", "Stockholm"], ["Unmapped city", "Malmö"]]) {
    const link = screen.getByRole<HTMLAnchorElement>("link", {
      name: `Google Maps, directions from ${from} to ${to} (opens in Google Maps in a new tab)`,
    });
    expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({ api: "1", origin: from, destination: to });
  }
});

it("keeps flights visible without offering directions for them", () => {
  const html = renderToStaticMarkup(tripPanel({
    ...snapshot,
    stays: snapshot.stays.slice(0, 2),
    travelLegs: snapshot.travelLegs.map(leg => ({ ...leg, mode: "flight" })),
  }));
  expect(html).toContain("flight");
  expect(html).not.toContain("google.com/maps");
});

it("offers the current day when the trip has no stays", () => {
  const html = renderToStaticMarkup(tripPanel({ ...snapshot, stays: [], travelLegs: [] }));
  expect(html).toContain("Open 19 Dec");
  expect(html).toContain("Back to Plan");
  expect(html).toContain("Add a city stay to start the trip route.");
});

it("keeps the route browsable when offline and restores only eligible stop edits", () => {
  const trip: TripSnapshot = {
    ...snapshot,
    places: [...snapshot.places, { id: "museum", name: "Museum", city: "Copenhagen" }],
    activities: [
      { id: "first", date: dates[0], placeId: "pier" },
      { id: "second", date: dates[0], placeId: "park" },
      { id: "fixed", date: dates[0], placeId: null, title: "Lunch", startTime: "12:00" },
      { id: "coffee", date: dates[0], placeId: null, title: "Coffee" },
    ],
  };
  const onDate = vi.fn();
  const onAdd = vi.fn(() => true);
  const onMove = vi.fn();
  const onRemove = vi.fn();
  const callback = () => {};
  const panel = (canEdit: boolean) => (
    <TripEditingContext.Provider value={{ canEdit, reason: "Editing is paused while offline." }}>
      <RoutePanel snapshot={trip} date={dates[0]} dates={dates} onDate={onDate} onClose={callback}
        onAdd={onAdd} onMove={onMove} onRemove={onRemove} onStays={callback} onJourney={callback} />
    </TripEditingContext.Provider>
  );
  const view = render(panel(true));
  fireEvent.click(screen.getByRole("button", { name: "Open 19 Dec" }));
  const place = screen.getByRole<HTMLSelectElement>("combobox", { name: "Add a saved place" });
  const add = screen.getByRole<HTMLButtonElement>("button", { name: "Add stop" });
  const move = screen.getByRole<HTMLButtonElement>("button", { name: "Move Park down" });
  const remove = screen.getByRole<HTMLButtonElement>("button", { name: "Remove Pier from this day" });
  const boundary = screen.getByRole<HTMLButtonElement>("button", { name: "Move Pier up" });
  const timedUp = screen.getByRole<HTMLButtonElement>("button", { name: "Move Lunch up" });
  const timedDown = screen.getByRole<HTMLButtonElement>("button", { name: "Move Lunch down" });
  fireEvent.change(place, { target: { value: "museum" } });
  expect(add.disabled).toBe(false);
  expect(move.disabled).toBe(false);
  expect(boundary.disabled).toBe(true);
  expect(timedUp.disabled).toBe(true);
  expect(timedDown.disabled).toBe(true);

  view.rerender(panel(false));
  expect(place.disabled).toBe(true);
  expect(add.disabled).toBe(true);
  expect(move.disabled).toBe(true);
  expect(remove.disabled).toBe(true);
  expect(move.title).toBe("Editing is paused while offline.");
  fireEvent.submit(add.form!);
  fireEvent.click(move);
  fireEvent.click(remove);
  expect(onAdd).not.toHaveBeenCalled();
  expect(onMove).not.toHaveBeenCalled();
  expect(onRemove).not.toHaveBeenCalled();
  const walkToPier = screen.getByRole<HTMLAnchorElement>("link", { name: /^Walk, walking directions from your location to Pier \(/ });
  expect(Object.fromEntries(new URL(walkToPier.href).searchParams)).toEqual({
    api: "1", destination: "55.68,12.59", travelmode: "walking",
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Date" }), { target: { value: dates[1] } });
  expect(onDate).toHaveBeenCalledWith(dates[1]);

  view.rerender(panel(true));
  expect(place.disabled).toBe(false);
  expect(boundary.disabled).toBe(true);
  expect(timedUp.disabled).toBe(true);
  expect(timedDown.disabled).toBe(true);
  fireEvent.click(move);
  fireEvent.click(remove);
  fireEvent.click(add);
  expect(onMove).toHaveBeenCalledWith("second", 1);
  expect(onRemove).toHaveBeenCalledWith("first");
  expect(onAdd).toHaveBeenCalledWith(trip.places[2]);
});

it("shares dates with Plan and reuses an added stop's ID when queued updates replay", () => {
  vi.setSystemTime(new Date("2026-12-18T16:00:00Z"));
  const scrollDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  try {
    const trip = { ...snapshot, trip: { ...snapshot.trip, timeZone: "Asia/Tokyo" } };
    const update = vi.fn((_updater: TripUpdater) => true);
    const view = render(<PlanPage snapshot={trip} update={update} />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Today" }).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Route" }));
    fireEvent.click(screen.getByRole("button", { name: "Open 19 Dec" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Add a saved place" }), { target: { value: "pier" } });
    fireEvent.click(screen.getByRole("button", { name: "Add stop" }));

    const addStop = update.mock.calls[0][0];
    const optimistic = addStop(trip);
    const replayed = addStop(trip);
    expect(optimistic.activities[0].date).toBe(dates[0]);
    expect(replayed.activities[0].id).toBe(optimistic.activities[0].id);

    view.rerender(<PlanPage snapshot={optimistic} update={update} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Pier from this day" }));
    const removeStop = update.mock.calls[1][0];
    expect(removeStop(replayed).activities).toEqual([]);

    fireEvent.change(screen.getByRole("combobox", { name: "Date" }), { target: { value: dates[1] } });
    fireEvent.click(screen.getByRole("button", { name: "Back to Plan" }));
    expect(screen.getByRole("button", { name: "20 Dec" }).getAttribute("aria-current")).toBe("date");
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(screen.getByRole("button", { name: "19 Dec" }).getAttribute("aria-current")).toBe("date");
  } finally {
    cleanup();
    if (scrollDescriptor) Object.defineProperty(Element.prototype, "scrollIntoView", scrollDescriptor);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    vi.useRealTimers();
  }
});
