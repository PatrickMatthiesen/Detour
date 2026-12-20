// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTripWorkspace } from "./trip-workspace";
import type { TripSnapshot } from "./types";

const firstDay = "2026-10-01";
const secondDay = "2026-10-02";
const overlapDay = "2026-10-03";
const returnDay = "2026-10-05";
const lastDay = "2026-10-07";

function trip(): TripSnapshot {
  return {
    version: 1,
    trip: { id: "trip", name: "Japan", startDate: firstDay, endDate: lastDay, timeZone: "Asia/Tokyo" },
    stays: [
      { id: "first-tokyo", city: "Tokyo", checkIn: "2026-09-30", checkOut: secondDay },
      { id: "extension", city: "Tokyo", checkIn: secondDay, checkOut: returnDay },
      { id: "kyoto", city: "Kyoto", checkIn: overlapDay, checkOut: "2026-10-06" },
      { id: "return-tokyo", city: "Tokyo", checkIn: returnDay, checkOut: "2026-10-08" },
    ],
    places: [{ id: "museum", name: "Museum", city: "Tokyo" }],
    activities: [
      { id: "museum-visit", date: firstDay, placeId: "museum" },
      { id: "next-stop", date: secondDay, placeId: null },
      { id: "cancelled-stop", date: firstDay, placeId: null, status: "cancelled" },
    ],
    travelLegs: [],
    bookings: [],
    tasks: [],
    packingItems: [],
  };
}

function workspace(planning = false, snapshot = trip()) {
  const openPlan = vi.fn();
  return {
    ...renderHook((props) => useTripWorkspace(props.snapshot, props.planning, openPlan), {
      initialProps: { planning, snapshot },
    }),
    openPlan,
    snapshot,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-01T14:59:59Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useTripWorkspace", () => {
  it("selects the exact grouped visit and retains it on dates shared with another stay", () => {
    const { result, openPlan } = workspace();
    expect(result.current.visits.map(({ id }) => id)).toEqual(["first-tokyo", "kyoto", "return-tokyo"]);
    expect(result.current).toMatchObject({ date: firstDay, level: "city", visitId: "first-tokyo", fitKey: 0 });

    act(() => result.current.selectVisit("return-tokyo"));
    expect(result.current).toMatchObject({
      date: returnDay, city: "Tokyo", visitId: "return-tokyo", level: "city", fitKey: 1, revealKey: 1,
    });
    expect(openPlan).toHaveBeenCalledTimes(1);

    act(() => result.current.selectDate(lastDay));
    act(() => result.current.selectVisit("return-tokyo"));
    expect(result.current.date).toBe(lastDay);

    act(() => result.current.selectVisit("kyoto"));
    expect(result.current).toMatchObject({ date: overlapDay, city: "Kyoto", visitId: "kyoto" });
    act(() => result.current.selectDate("2026-10-04"));
    expect(result.current).toMatchObject({ city: "Kyoto", visitId: "kyoto", level: "day" });

    act(() => result.current.selectVisit("first-tokyo"));
    expect(result.current).toMatchObject({ date: "2026-10-04", city: "Tokyo", visitId: "first-tokyo" });
    act(() => result.current.selectDate(lastDay));
    act(() => result.current.selectVisit("first-tokyo"));
    expect(result.current.date).toBe(firstDay);
  });

  it("preserves selection and saved places filter on passive zoom and tab changes", () => {
    const { result, rerender, openPlan, snapshot } = workspace(true);
    expect(result.current).toMatchObject({ level: "day", showSaved: true });

    act(() => result.current.selectVisit("kyoto"));
    act(() => result.current.setShowSaved(false));
    act(() => result.current.setLevel("trip", false));
    rerender({ snapshot, planning: false });
    rerender({ snapshot, planning: true });
    expect(result.current).toMatchObject({
      planning: true, level: "trip", date: overlapDay, city: "Kyoto", visitId: "kyoto",
      showSaved: false, fitKey: 1, revealKey: 1,
    });
    expect(openPlan).not.toHaveBeenCalled();

    act(() => result.current.setLevel("trip", true));
    act(() => result.current.setLevel("city", true));
    expect(result.current).toMatchObject({ level: "city", fitKey: 3, revealKey: 1 });
    act(() => result.current.setLevel("day"));
    expect(result.current).toMatchObject({ level: "day", fitKey: 3, revealKey: 1 });
  });

  it("focuses an active day's stop without fitting and clears focus on date selection", () => {
    const { result, rerender, openPlan, snapshot } = workspace();
    act(() => {
      result.current.selectStop("next-stop");
      result.current.selectStop("cancelled-stop");
    });
    expect(result.current.activeId).toBeNull();
    expect(openPlan).not.toHaveBeenCalled();

    act(() => result.current.selectStop("museum-visit"));
    expect(result.current).toMatchObject({ activeId: "museum-visit", level: "day", fitKey: 0, revealKey: 1 });
    expect(openPlan).toHaveBeenCalledTimes(1);
    rerender({ snapshot, planning: true });
    act(() => result.current.setLevel("trip", false));
    expect(result.current.activeId).toBe("museum-visit");

    act(() => result.current.selectPlace("museum"));
    act(() => result.current.selectPlace("unknown"));
    expect(result.current).toMatchObject({ placeId: "museum", fitKey: 0, revealKey: 2 });
    act(() => result.current.clearPlace());
    expect(result.current.placeId).toBeNull();
    act(() => result.current.selectPlace("museum"));
    act(() => result.current.selectDate(firstDay));
    expect(result.current).toMatchObject({ activeId: null, placeId: null, level: "day", fitKey: 1, revealKey: 4 });

    act(() => result.current.selectDate(secondDay));
    expect(result.current.stops.map(({ id }) => id)).toEqual(["next-stop"]);
    expect(openPlan).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed or unavailable selections and clears stale focus after snapshot edits", () => {
    const input = trip();
    input.stays.push(
      { id: "bad-range", city: "Osaka", checkIn: overlapDay, checkOut: "2026-10-32" },
      { id: "out-of-trip", city: "Osaka", checkIn: "2026-10-09", checkOut: "2026-10-10" },
    );
    const { result, rerender, openPlan } = workspace(false, input);
    act(() => {
      result.current.selectVisit("missing");
      result.current.selectVisit("extension");
      result.current.selectVisit("bad-range");
      result.current.selectVisit("out-of-trip");
      result.current.selectDate("2026-10-32");
      result.current.selectDate("2026-09-30");
    });
    expect(result.current).toMatchObject({ date: firstDay, fitKey: 0, revealKey: 0 });
    expect(openPlan).not.toHaveBeenCalled();

    act(() => result.current.selectStop("museum-visit"));
    act(() => result.current.selectPlace("museum"));
    rerender({ snapshot: { ...input, places: [], activities: [] }, planning: true });
    expect(result.current).toMatchObject({ activeId: null, placeId: null, fitKey: 0, revealKey: 2 });

    act(() => result.current.selectVisit("kyoto"));
    rerender({ snapshot: { ...input, stays: input.stays.filter(({ id }) => id !== "kyoto") }, planning: true });
    expect(result.current).toMatchObject({ date: overlapDay, city: "Tokyo", visitId: "first-tokyo" });
  });

  it("uses the default at local midnight and on trip change, and clamps an edited range", () => {
    const { result, rerender, snapshot } = workspace(true);
    act(() => result.current.selectDate(lastDay));
    const shortened = { ...snapshot, trip: { ...snapshot.trip, endDate: returnDay } };
    rerender({ snapshot: shortened, planning: true });
    expect(result.current).toMatchObject({ date: returnDay, fitKey: 1 });

    act(() => vi.advanceTimersByTime(30_000));
    expect(result.current).toMatchObject({ date: secondDay, fitKey: 1, revealKey: 1 });
    act(() => result.current.selectDate(returnDay));
    const other = { ...shortened, trip: { ...shortened.trip, id: "other" } };
    rerender({ snapshot: other, planning: true });
    expect(result.current.date).toBe(secondDay);

    const invalid = { ...other, trip: { ...other.trip, endDate: "2026-10-32" } };
    rerender({ snapshot: invalid, planning: true });
    expect(result.current).toMatchObject({ date: "", visitId: null, stops: [] });
  });
});
