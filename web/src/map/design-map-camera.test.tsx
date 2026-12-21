// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TripWorkspace } from "../trip-workspace";
import { DesignMap } from "./design-map";

const { mapConstructor } = vi.hoisted(() => ({ mapConstructor: vi.fn() }));

vi.mock("maplibre-gl", () => ({
  default: {
    Map: mapConstructor,
    NavigationControl: class {},
    Popup: class { remove() {} },
  },
}));
vi.mock("../plan/RouteMap", () => ({
  default: () => null,
  addRouteLayers: vi.fn(),
  routeSource: "route",
}));
vi.mock("./location-control", () => ({ locationControl: vi.fn() }));

const visit = {
  id: "visit", name: "Route city", coordinates: [10, 20] as [number, number],
  checkIn: "2040-01-01", checkOut: "2040-01-03", accommodation: "",
};
const stop = {
  id: "stop", name: "Route stop", coordinates: [11, 21] as [number, number],
  activity: { id: "activity", date: "2040-01-01", title: "Route stop", placeId: "route-place" },
};
const browsePlace = {
  id: "browse", name: "Browse place", city: "Browse city", longitude: 30, latitude: 40,
};
const props = { places: [browsePlace], selected: new Set<string>() };

function workspace(overrides: Partial<TripWorkspace> = {}): TripWorkspace {
  return {
    planning: true, level: "city", visits: [visit], stops: [stop], date: "2040-01-01",
    city: visit.name, visitId: visit.id, activeId: null, showSaved: true, fitKey: 0,
    revealKey: 0, placeId: null, setLevel: vi.fn(), setShowSaved: vi.fn(),
    selectVisit: vi.fn(), selectStop: vi.fn(), selectPlace: vi.fn(), clearPlace: vi.fn(),
    selectDate: vi.fn(), ...overrides,
  };
}

function setup(initial: TripWorkspace) {
  let height = 400;
  let width = 800;
  let projectedWidth = width;
  let center: [number, number] = visit.coordinates;
  let destination: [number, number] | undefined;
  let notifyResize: () => void;
  const listeners = new Map<string, (event?: { originalEvent: Event }) => void>();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { notifyResize = callback; }
    observe() {}
    disconnect() {}
  });
  const map = {
    on: (event: string, handler: unknown) => {
      if (typeof handler === "function") listeners.set(event, handler as () => void);
    },
    getContainer: () => container,
    getCanvas: () => document.createElement("canvas"),
    getCenter: () => ({ lng: center[0] }),
    getZoom: () => 9,
    project: vi.fn(([lng, lat]: [number, number]) => ({
      x: projectedWidth / 2 + (lng - center[0]) * 50,
      y: height / 2 - (lat - center[1]) * 50,
    })),
    resize: vi.fn(() => { projectedWidth = width; }),
    isEasing: () => !!destination,
    easeTo: vi.fn(({ center: target }: { center: [number, number] }) => { destination = target; }),
    stop: vi.fn(() => { destination = undefined; }),
    fitBounds: vi.fn((bounds: [[number, number], [number, number]]) => { center = bounds[0]; }),
    jumpTo: vi.fn(({ center: target }: { center: [number, number] }) => { center = target; }),
    addControl: vi.fn(), addSource: vi.fn(), addLayer: vi.fn(), addImage: vi.fn(),
    getSource: vi.fn(), setPaintProperty: vi.fn(), remove: vi.fn(),
  };
  let container: HTMLElement;
  mapConstructor.mockImplementation(function ({ container: host }: { container: HTMLElement }) {
    container = host;
    Object.defineProperties(host, {
      clientWidth: { get: () => width }, clientHeight: { get: () => height },
    });
    return map;
  });
  const view = render(<DesignMap {...props} workspace={initial} />);
  act(() => listeners.get("load")?.());
  map.fitBounds.mockClear();
  map.jumpTo.mockClear();
  map.easeTo.mockClear();
  return {
    map,
    show: (next: TripWorkspace, city?: string, focusedPlaceId?: string) => {
      view.rerender(<DesignMap {...props} workspace={next} city={city} focusedPlaceId={focusedPlaceId} />);
    },
    finishBrowseEase: () => {
      if (destination) center = destination;
      destination = undefined;
    },
    pan: () => {
      center = [browsePlace.longitude, browsePlace.latitude];
      act(() => listeners.get("movestart")?.({ originalEvent: new Event("pointermove") }));
    },
    setSize: (nextWidth: number, nextHeight: number, notify = true) => {
      width = nextWidth;
      height = nextHeight;
      if (notify) act(() => notifyResize());
    },
  };
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, getImageData() {},
  } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  mapConstructor.mockReset();
});

describe("Plan map camera", () => {
  it("refits the current level after browsing outside its bounds with the same fit key", () => {
    const plan = workspace();
    const { map, show, finishBrowseEase } = setup(plan);
    show({ ...plan, planning: false });
    show({ ...plan, planning: false }, browsePlace.city, browsePlace.id);
    expect(map.easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [30, 40] }));
    finishBrowseEase();

    show(plan);

    expect(map.fitBounds).toHaveBeenCalledExactlyOnceWith([visit.coordinates, stop.coordinates], expect.objectContaining({ maxZoom: 10 }));
    expect(map.jumpTo).not.toHaveBeenCalled();
  });

  it("stops an in-flight browse ease and keeps the camera when the route is visible", () => {
    const plan = workspace();
    const { map, show, finishBrowseEase } = setup(plan);
    show({ ...plan, planning: false });
    show({ ...plan, planning: false }, browsePlace.city);
    expect(map.isEasing()).toBe(true);

    show(plan);
    finishBrowseEase();

    expect(map.stop).toHaveBeenCalledTimes(1);
    expect(map.getCenter().lng).toBe(visit.coordinates[0]);
    expect(map.fitBounds).not.toHaveBeenCalled();
    expect(map.jumpTo).not.toHaveBeenCalled();
  });

  it("uses the new viewport dimensions before its resize notification", () => {
    const plan = workspace();
    const { map, show, setSize } = setup(plan);
    show({ ...plan, planning: false });
    setSize(200, 400, false);

    show(plan);

    expect(map.fitBounds).not.toHaveBeenCalled();
    expect(map.jumpTo).not.toHaveBeenCalled();
  });

  it("checks a hidden Plan entry once the mobile map reopens", () => {
    const plan = workspace({ level: "day" });
    const { map, show, finishBrowseEase, setSize } = setup(plan);
    show({ ...plan, planning: false });
    show({ ...plan, planning: false }, browsePlace.city);
    finishBrowseEase();
    setSize(360, 0);

    show(plan);
    expect(map.jumpTo).not.toHaveBeenCalled();
    setSize(360, 250);

    expect(map.jumpTo).toHaveBeenCalledExactlyOnceWith({ center: stop.coordinates, zoom: 14 });
  });

  it("keeps a pin fit pending through Places and a hidden Plan entry", () => {
    const places = workspace({ planning: false });
    const { map, show, setSize } = setup(places);
    const clicked = { ...places, fitKey: 1 };
    show(clicked);
    expect(map.fitBounds).not.toHaveBeenCalled();

    setSize(360, 0);
    show({ ...clicked, planning: true });
    expect(map.fitBounds).not.toHaveBeenCalled();
    setSize(360, 250);

    expect(map.fitBounds).toHaveBeenCalledTimes(1);
  });

  it("keeps a manual pan in Plan through rerenders and drawer resizing", () => {
    const plan = workspace();
    const { map, show, pan, setSize } = setup(plan);
    pan();
    show({ ...plan, showSaved: false }, browsePlace.city);
    setSize(500, 300);

    expect(map.fitBounds).not.toHaveBeenCalled();
    expect(map.jumpTo).not.toHaveBeenCalled();
    expect(map.easeTo).not.toHaveBeenCalled();
    expect(map.getCenter().lng).toBe(browsePlace.longitude);
  });
});
