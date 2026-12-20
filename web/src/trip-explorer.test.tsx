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
import { useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { TripExplorer } from "./TripExplorer";
import { validatePlacesSearch } from "./places/places-search";
import type { TripWorkspace } from "./trip-workspace";
import type { TripSnapshot } from "./types";

const mapMounted = vi.fn();

vi.mock("./map/design-map", () => ({
  DesignMap: ({ workspace }: { workspace?: TripWorkspace }) => {
    useEffect(() => { mapMounted(); }, []);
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

vi.mock("./plan/PlanPage", () => ({
  default: ({ workspace }: { workspace: TripWorkspace }) => (
    <>
      <output aria-label="Plan date">{workspace.date}</output>
      <output aria-label="Plan visit">{workspace.visitId}</output>
      {workspace.stops.map(stop => (
        <button key={stop.id} type="button" aria-pressed={workspace.activeId === stop.id}
          onClick={() => workspace.selectStop(stop.id)}>
          {stop.name}
        </button>
      ))}
    </>
  ),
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

it("keeps one map and retains the return visit and active stop across Places and Plan", async () => {
  vi.setSystemTime(new Date(`${firstDate}T12:00:00Z`));
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("scrollTo", vi.fn());
  const fetch = vi.fn(() => { throw new Error("This test runs without network access."); });
  vi.stubGlobal("fetch", fetch);

  function Shell() {
    const planning = useLocation({ select: location => location.pathname === "/plan" });
    return (
      <TripExplorer snapshot={snapshot} update={() => false} planning={planning} header={
        <nav aria-label="Main navigation">
          <Link to="/">Places</Link>
          <Link to="/plan">Plan</Link>
        </nav>
      } />
    );
  }

  const root = createRootRoute({ component: Shell, validateSearch: validatePlacesSearch });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/" }),
      createRoute({ getParentRoute: () => root, path: "/plan" }),
    ]),
  });
  render(<RouterProvider router={router} />);

  await screen.findByRole("complementary", { name: "Places panel" });
  const map = screen.getByRole("group", { name: "Trip map" });
  fireEvent.click(within(map).getByRole("button", { name: `Alder Quay, ${returnDate}` }));

  await screen.findByRole("complementary", { name: "Plan panel" });
  expect(router.state.location.pathname).toBe("/plan");
  expect(screen.getByLabelText("Plan date").textContent).toBe(returnDate);
  expect(screen.getByLabelText("Plan visit").textContent).toBe("return");
  const stop = screen.getByRole("button", { name: "Bell tower tour" });
  expect(stop.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(stop);
  expect(stop.getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("link", { name: "Places" }));
  await screen.findByRole("complementary", { name: "Places panel" });
  expect(screen.getByRole("group", { name: "Trip map" })).toBe(map);

  fireEvent.click(screen.getByRole("link", { name: "Plan" }));
  await screen.findByRole("complementary", { name: "Plan panel" });
  expect(screen.getByLabelText("Plan date").textContent).toBe(returnDate);
  expect(screen.getByLabelText("Plan visit").textContent).toBe("return");
  expect(screen.getByRole("button", { name: "Bell tower tour" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("group", { name: "Trip map" })).toBe(map);
  expect(mapMounted).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});
