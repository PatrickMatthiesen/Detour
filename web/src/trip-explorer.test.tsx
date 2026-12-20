// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { TripExplorer } from "./TripExplorer";
import { validatePlacesSearch } from "./places/places-search";
import { placeEndpoint, type DayStop } from "./plan/route";
import type { TripWorkspace } from "./trip-workspace";
import type { Place, TripSnapshot } from "./types";

const mapMounted = vi.fn();
const mapRendered = vi.fn<(places: Place[], stops: DayStop[] | undefined) => void>();
const fetch = vi.fn(() => { throw new Error("This test runs without network access."); });

vi.mock("./map/design-map", () => ({
  DesignMap: ({ places, workspace }: { places: Place[]; workspace?: TripWorkspace }) => {
    useEffect(() => { mapMounted(); }, []);
    mapRendered(places, workspace?.stops);
    return (
      <div role="group" aria-label="Trip map">
        {workspace?.visits.map(visit => (
          <button key={visit.id} type="button" onClick={() => workspace.selectVisit(visit.id)}>
            {visit.name}, {visit.checkIn}
          </button>
        ))}
      </div>
    );
  },
}));

const firstDate = "2041-05-01";
const returnDate = "2041-05-04";
const snapshot: TripSnapshot = {
  version: 1,
  trip: { id: "shared-explorer-test", name: "Harbor circuit", startDate: firstDate, endDate: "2041-05-06", timeZone: "UTC" },
  stays: [
    { id: "first", city: "Alder Quay", checkIn: firstDate, checkOut: "2041-05-02" },
    { id: "middle", city: "Juniper Reach", checkIn: "2041-05-02", checkOut: returnDate },
    { id: "return", city: "Alder Quay", checkIn: returnDate, checkOut: "2041-05-06" },
  ],
  activities: [{ id: "bell-tower", placeId: null, title: "Bell tower tour", date: returnDate }],
  places: [],
  travelLegs: [],
  bookings: [],
  tasks: [],
  packingItems: [],
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  mapMounted.mockClear();
  mapRendered.mockClear();
  fetch.mockClear();
  vi.setSystemTime(new Date(`${firstDate}T12:00:00Z`));
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", fetch);
});

function renderExplorer(initialSnapshot: TripSnapshot, initialPath = "/") {
  let rawSnapshot = initialSnapshot;
  function Shell() {
    const planning = useLocation({ select: location => location.pathname === "/plan" });
    const [current, setCurrent] = useState(initialSnapshot);
    return (
      <TripExplorer snapshot={current} update={mutate => {
        rawSnapshot = mutate(rawSnapshot);
        setCurrent(rawSnapshot);
        return true;
      }} planning={planning} header={
        <nav aria-label="Main navigation">
          <Link to="/">Places</Link>
          <Link to="/plan">Plan</Link>
        </nav>
      } />
    );
  }

  const root = createRootRoute({ component: Shell, validateSearch: validatePlacesSearch });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [initialPath] }),
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/" }),
      createRoute({ getParentRoute: () => root, path: "/plan" }),
    ]),
  });
  render(<RouterProvider router={router} />);
  return { router, getRawSnapshot: () => rawSnapshot };
}

it("keeps one map and retains the return visit and active stop across Places and Plan", async () => {
  const { router } = renderExplorer(snapshot);

  await screen.findByRole("complementary", { name: "Places panel" });
  const map = screen.getByRole("group", { name: "Trip map" });
  fireEvent.click(within(map).getByRole("button", { name: `Alder Quay, ${returnDate}` }));

  await screen.findByRole("complementary", { name: "Plan panel" });
  expect(router.state.location.pathname).toBe("/plan");
  expect(screen.getByRole("button", { name: "4 May" }).getAttribute("aria-current")).toBe("date");
  expect((screen.getByRole("combobox", { name: "City visit" }) as HTMLSelectElement).value).toBe("return");
  const stop = screen.getByRole("button", { name: "Bell tower tour" });
  expect(stop.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(stop);
  expect(stop.getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("link", { name: "Places" }));
  await screen.findByRole("complementary", { name: "Places panel" });
  expect(screen.getByRole("group", { name: "Trip map" })).toBe(map);

  fireEvent.click(screen.getByRole("link", { name: "Plan" }));
  await screen.findByRole("complementary", { name: "Plan panel" });
  expect(screen.getByRole("button", { name: "4 May" }).getAttribute("aria-current")).toBe("date");
  expect((screen.getByRole("combobox", { name: "City visit" }) as HTMLSelectElement).value).toBe("return");
  expect(screen.getByRole("button", { name: "Bell tower tour" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("group", { name: "Trip map" })).toBe(map);
  expect(mapMounted).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});

it("uses the saved map coordinates for a scheduled curated place without saving the fallback", async ({ onTestFinished }) => {
  const dialogPrototype = HTMLDialogElement.prototype;
  const showModal = Object.getOwnPropertyDescriptor(dialogPrototype, "showModal");
  Object.defineProperty(dialogPrototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) { this.open = true; },
  });
  onTestFinished(() => {
    if (showModal) Object.defineProperty(dialogPrototype, "showModal", showModal);
    else Reflect.deleteProperty(dialogPrototype, "showModal");
  });

  const otherPlace = { id: "park", name: "Park", city: "Tokyo" };
  const temple = { id: "gotokuji", name: "Gotokuji Temple", city: "Tokyo", latitude: null, longitude: null };
  const { getRawSnapshot } = renderExplorer({ ...snapshot, places: [otherPlace, temple] }, "/plan");

  const plan = await screen.findByRole("complementary", { name: "Plan panel" });
  fireEvent.click(within(plan).getByRole("button", { name: "Add stop" }));
  fireEvent.click(within(plan).getByRole("button", { name: /^Gotokuji Temple/ }));
  const details = screen.getByRole("dialog", { name: temple.name });
  expect(within(details).getByText("Latitude: 35.64877778; longitude: 139.64741667")).toBeTruthy();
  fireEvent.click(within(details).getByRole("button", { name: "Add to this day" }));

  const [places, stops] = mapRendered.mock.lastCall ?? [];
  const mapPlace = places?.find(place => place.id === temple.id);
  const stop = stops?.find(stop => stop.activity.placeId === temple.id);
  assert.isDefined(mapPlace);
  expect(mapPlace).toMatchObject({ latitude: 35.64877778, longitude: 139.64741667 });
  expect(stop?.coordinates).toEqual([mapPlace.longitude, mapPlace.latitude]);
  expect(stop?.place).toEqual(mapPlace);

  fireEvent.click(within(plan).getByRole("button", { name: "Options for Gotokuji Temple" }));
  const walk = within(plan).getByRole("link", { name: /^Walk,.*Gotokuji Temple/ });
  const destination = new URL((walk as HTMLAnchorElement).href).searchParams.get("destination");
  expect(destination).toBe(placeEndpoint(mapPlace));
  expect(getRawSnapshot().places).toEqual([otherPlace, { ...temple, selected: true }]);
  expect(temple).toMatchObject({ latitude: null, longitude: null });
});
