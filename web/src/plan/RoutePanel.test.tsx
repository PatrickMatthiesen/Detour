// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { TripEditingContext } from "../trip-editing";
import type { TripUpdater } from "../trip-store";
import { useTripWorkspace, type TripWorkspace } from "../trip-workspace";
import type { TripSnapshot } from "../types";
import PlanPage from "./PlanPage";
import { dayStops, routeVisits } from "./route";
import RoutePanel from "./RoutePanel";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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

const noop = () => {};

function tripPanel(trip = snapshot) {
  const workspace: TripWorkspace = {
    planning: true, level: "trip", visits: routeVisits(trip), stops: [],
    date: dates[0], city: "Copenhagen", visitId: "copenhagen", activeId: null,
    showSaved: true, fitKey: 0, revealKey: 0, setLevel: noop, setShowSaved: noop,
    selectVisit: noop, selectStop: noop, selectPlace: noop, placeId: null, clearPlace: noop, selectDate: noop,
  };
  return <RoutePanel snapshot={trip} workspace={workspace} onUpdate={() => true}
    onRemove={noop} onMove={noop} onVisit={noop} onStays={noop} onJourney={noop} onDetails={noop} />;
}

function Plan({ trip, update = () => true, expose }: {
  trip: TripSnapshot;
  update?: (fn: TripUpdater) => boolean;
  expose?: (workspace: TripWorkspace) => void;
}) {
  const workspace = useTripWorkspace(trip, true, noop);
  expose?.(workspace);
  return <PlanPage snapshot={trip} workspace={workspace} update={update} />;
}

const stopTrip: TripSnapshot = {
  ...snapshot,
  places: [...snapshot.places, { id: "museum", name: "Museum", city: "Copenhagen" }],
  activities: [
    { id: "first", date: dates[0], placeId: "pier" },
    { id: "second", date: dates[0], placeId: "park" },
    { id: "fixed", date: dates[0], placeId: null, title: "Lunch", startTime: "12:00" },
    { id: "coffee", date: dates[0], placeId: null, title: "Coffee" },
  ],
};

function button(name: string | RegExp) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

function installDialogMock() {
  const original = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value(this: HTMLDialogElement) { this.open = true; },
  });
  return () => {
    if (original) Object.defineProperty(HTMLDialogElement.prototype, "showModal", original);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  };
}
it("keeps an unmapped city in the numbered route and separates unmatched journeys", () => {
  const html = renderToStaticMarkup(tripPanel());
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

it("opens a day from the trip when there are no stays", () => {
  render(<Plan trip={{ ...snapshot, stays: [], travelLegs: [] }} />);
  fireEvent.click(button("Trip"));
  expect(screen.getByText("Add a city stay to start the trip route.")).toBeTruthy();
  fireEvent.click(button("19 Dec"));
  expect(button("19 Dec").getAttribute("aria-current")).toBe("date");
  expect(screen.getByText("No stops planned for this day.")).toBeTruthy();
});

it("keeps Plan browsable when offline and restores eligible stop edits", () => {
  const update = vi.fn((_updater: TripUpdater) => true);
  const panel = (canEdit: boolean) => (
    <TripEditingContext.Provider value={{ canEdit, reason: "Editing is paused while offline." }}>
      <Plan trip={stopTrip} update={update} />
    </TripEditingContext.Provider>
  );
  const view = render(panel(true));
  fireEvent.click(button("19 Dec"));
  expect(screen.queryByRole("searchbox")).toBeNull();
  fireEvent.click(button("Add stop"));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "copenhagen museum" } });
  const add = button("Add Museum to this day");
  for (const name of ["Pier", "Park", "Lunch"]) fireEvent.click(button(`Options for ${name}`));
  const move = button("Move Park down");
  const remove = button("Remove Pier from this day");
  const boundary = button("Move Pier up");
  const timedUp = button("Move Lunch up");
  const timedDown = button("Move Lunch down");
  const time = screen.getByLabelText<HTMLInputElement>("Start time for Lunch");
  expect(add.disabled).toBe(false);
  expect(move.disabled).toBe(false);
  expect(boundary.disabled).toBe(true);
  expect(timedUp.disabled).toBe(false);
  expect(timedDown.disabled).toBe(false);

  view.rerender(panel(false));
  expect(add.disabled).toBe(true);
  expect(move.disabled).toBe(true);
  expect(timedUp.disabled).toBe(true);
  expect(timedDown.disabled).toBe(true);
  expect(remove.disabled).toBe(true);
  expect(time.disabled).toBe(true);
  expect(move.title).toBe("Editing is paused while offline.");
  for (const action of [add, move, timedUp, timedDown, remove]) fireEvent.click(action);
  expect(update).not.toHaveBeenCalled();
  const walkToPier = screen.getByRole<HTMLAnchorElement>("link", { name: /^Walk, walking directions from your location to Pier \(/ });
  expect(Object.fromEntries(new URL(walkToPier.href).searchParams)).toEqual({
    api: "1", destination: "55.68,12.59", travelmode: "walking",
  });
  const transitToPark = screen.getByRole<HTMLAnchorElement>("link", { name: /^Transit, transit directions from Pier to Park \(/ });
  expect(new URL(transitToPark.href).searchParams.get("origin")).toBe("55.68,12.59");

  view.rerender(panel(true));
  expect(boundary.disabled).toBe(true);
  expect(timedUp.disabled).toBe(false);
  expect(timedDown.disabled).toBe(false);
  fireEvent.click(move);
  expect(dayStops(update.mock.calls[0][0](stopTrip), dates[0]).map(stop => stop.id))
    .toEqual(["first", "fixed", "second", "coffee"]);
  fireEvent.click(remove);
  expect(update.mock.calls[1][0](stopTrip).activities.some(activity => activity.id === "first")).toBe(false);
  fireEvent.click(add);
  expect(update.mock.calls[2][0](stopTrip).activities.at(-1)?.placeId).toBe("museum");

  fireEvent.click(button("20 Dec"));
  expect(button("20 Dec").getAttribute("aria-current")).toBe("date");
});

it("moves a timed stop above another timed stop and keeps both schedules", () => {
  const trip: TripSnapshot = {
    ...snapshot,
    activities: [
      { id: "afternoon", date: dates[0], placeId: "pier", startTime: "15:00", durationMinutes: 45 },
      { id: "morning", date: dates[0], placeId: "park", startTime: "09:00", durationMinutes: 20 },
    ],
  };
  const update = vi.fn((_updater: TripUpdater) => true);
  const view = render(<Plan trip={trip} update={update} />);
  fireEvent.click(button("19 Dec"));
  const stops = within(screen.getByRole("list", { name: "Planned stops" }));
  const pier = button(/^Pier 15:00, 45 min/);
  const park = button(/^Park 09:00, 20 min/);
  expect(stops.getAllByRole("listitem")).toEqual([pier.closest("li"), park.closest("li")]);

  fireEvent.click(button("Options for Park"));
  expect(button("Move Park down").disabled).toBe(true);
  fireEvent.click(button("Move Park up"));
  expect(update).toHaveBeenCalledTimes(1);
  const moved = update.mock.calls[0][0](trip);
  view.rerender(<Plan trip={moved} update={update} />);

  expect(stops.getAllByRole("listitem")).toEqual([park.closest("li"), pier.closest("li")]);
  expect(park.textContent).toContain("09:00, 20 min");
  expect(pier.textContent).toContain("15:00, 45 min");
  expect(button("Move Park up").disabled).toBe(true);
  expect(button("Move Park down").disabled).toBe(false);
});

it("shares dates with the trip route and reuses an added stop's ID when queued updates replay", () => {
  vi.setSystemTime(new Date("2026-12-18T16:00:00Z"));
  const trip = { ...snapshot, trip: { ...snapshot.trip, timeZone: "Asia/Tokyo" } };
  const update = vi.fn((_updater: TripUpdater) => true);
  const view = render(<Plan trip={trip} update={update} />);
  expect(button("Today").disabled).toBe(false);
  fireEvent.click(button("Trip"));
  const visits = screen.getByRole("list", { name: "City visits" });
  fireEvent.click(within(visits).getByRole("button", { name: /^Unmapped city/ }));
  expect(button("20 Dec").getAttribute("aria-current")).toBe("date");
  fireEvent.click(button("Today"));
  expect(button("19 Dec").getAttribute("aria-current")).toBe("date");
  fireEvent.click(button("Add stop"));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "pier" } });
  fireEvent.click(button("Add Pier to this day"));

  const addStop = update.mock.calls[0][0];
  const optimistic = addStop(trip);
  const replayed = addStop(trip);
  expect(optimistic.activities[0].date).toBe(dates[0]);
  expect(replayed.activities[0].id).toBe(optimistic.activities[0].id);

  view.rerender(<Plan trip={optimistic} update={update} />);
  fireEvent.click(button("Options for Pier"));
  fireEvent.click(button("Remove Pier from this day"));
  const removeStop = update.mock.calls[1][0];
  expect(removeStop(replayed).activities).toEqual([]);
});

it("reveals a stop selected by the map and preserves an open stop editor when the selection changes", async () => {
  let workspace!: TripWorkspace;
  const scrollDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  const scrollIntoView = vi.fn();
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
  try {
    const update = vi.fn((_updater: TripUpdater) => true);
    render(<Plan trip={stopTrip} update={update} expose={current => { workspace = current; }} />);
    fireEvent.click(button("19 Dec"));
    fireEvent.click(button("Options for Lunch"));
    const time = screen.getByLabelText<HTMLInputElement>("Start time for Lunch");
    const duration = screen.getByLabelText<HTMLInputElement>("Duration for Lunch");
    fireEvent.change(time, { target: { value: "13:15" } });

    act(() => workspace.selectStop("second"));
    expect(button(/^Park/).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(scrollIntoView.mock.contexts.at(-1)).toBe(button(/^Park/).closest("li")));
    expect(time.value).toBe("13:15");
    fireEvent.blur(time);
    fireEvent.change(duration, { target: { value: "25" } });
    fireEvent.blur(duration);
    const changed = update.mock.calls.reduce((trip, [mutation]) => mutation(trip), stopTrip);
    expect(changed.activities.find(activity => activity.id === "fixed")).toMatchObject({
      startTime: "13:15", durationMinutes: 25,
    });

    fireEvent.click(button(/^Pier/));
    expect(workspace.activeId).toBe("first");
  } finally {
    if (scrollDescriptor) Object.defineProperty(Element.prototype, "scrollIntoView", scrollDescriptor);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

it("preserves repeat visits, opens the whole-trip calendar and adds a place selected on the map", () => {
  const restoreDialog = installDialogMock();
  const trip = { ...snapshot, stays: [...snapshot.stays.slice(0, 2), { ...snapshot.stays[2], city: "Copenhagen" }] };
  let workspace!: TripWorkspace;
  const update = vi.fn((_updater: TripUpdater) => true);
  try {
    render(<Plan trip={trip} update={update} expose={current => { workspace = current; }} />);
    const visit = screen.getByRole<HTMLSelectElement>("combobox", { name: "City visit" });
    fireEvent.change(visit, { target: { value: "stockholm" } });
    expect(visit.value).toBe("stockholm");
    expect(workspace.level).toBe("city");
    expect(button("21 Dec").getAttribute("aria-current")).toBe("date");

    act(() => workspace.selectPlace("pier"));
    const details = screen.getByRole("dialog", { name: "Pier" });
    fireEvent.click(within(details).getByRole("button", { name: "Add to this day" }));
    expect(update.mock.calls[0][0](trip).activities[0]).toMatchObject({ placeId: "pier", date: dates[2] });
    expect(workspace.placeId).toBeNull();

    fireEvent.click(button("Whole trip"));
    const calendar = screen.getByRole("dialog", { name: "Whole trip calendar" });
    fireEvent.click(within(calendar).getByRole("button", { name: /Sunday.*20 December/i }));
    expect(screen.queryByRole("dialog", { name: "Whole trip calendar" })).toBeNull();
    expect(button("20 Dec").getAttribute("aria-current")).toBe("date");
  } finally {
    restoreDialog();
  }
});
