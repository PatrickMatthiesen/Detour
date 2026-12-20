// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import maplibregl from "maplibre-gl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RouteVisit } from "./route";
import RouteMap from "./RouteMap";

vi.mock("maplibre-gl", async (importOriginal) => {
  const createObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:maplibre-worker" });
  const { default: maplibre } = await importOriginal<{ default: typeof maplibregl }>().finally(() => {
    if (createObjectURL) Object.defineProperty(URL, "createObjectURL", createObjectURL);
    else Reflect.deleteProperty(URL, "createObjectURL");
  });
  class Marker {
    private position: [number, number] = [0, 0];
    private offset = { x: 0, y: 0 };

    constructor(private options: { element: HTMLElement }) {}

    setLngLat(position: [number, number]) {
      this.position = position;
      return this;
    }

    getLngLat() { return this.position; }
    getOffset() { return this.offset; }
    setOffset([x, y]: [number, number]) { this.offset = { x, y }; }
    addTo(map: maplibregl.Map) {
      map.getContainer().append(this.options.element);
      return this;
    }
    remove() { this.options.element.remove(); }
  }
  return { default: { ...maplibre, Marker } };
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  document.querySelector(".dk-map")?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tokyo: [number, number] = [139.69, 35.68];
const visits: RouteVisit[] = [
  { id: "tokyo-first", name: "Tokyo", coordinates: tokyo, checkIn: "2026-12-19", checkOut: "2026-12-21", accommodation: "" },
  { id: "kyoto", name: "Kyoto", coordinates: [135.77, 35.01], checkIn: "2026-12-21", checkOut: "2026-12-26", accommodation: "" },
  { id: "tokyo-return", name: "Tokyo", coordinates: tokyo, checkIn: "2026-12-26", checkOut: "2027-01-02", accommodation: "" },
  { id: "tokyo-last", name: "Tokyo", coordinates: tokyo, checkIn: "2027-01-04", checkOut: "2027-01-06", accommodation: "" },
];

function mapFixture() {
  const root = document.createElement("div");
  root.className = "dk-map";
  const container = document.createElement("div");
  root.append(container);
  document.body.append(root);
  vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 20, 240, 280));
  Object.defineProperties(container, {
    clientWidth: { value: 240 }, clientHeight: { value: 280 },
  });
  const events = new maplibregl.Evented();
  const map = {
    on: events.on.bind(events),
    getContainer: () => container,
    getSource: () => undefined,
    getCenter: () => ({ lng: tokyo[0] }),
    panBy: vi.fn(),
    project: () => ({ x: 120, y: 140, add: () => ({ x: 120, y: 140 }) }),
  } as unknown as maplibregl.Map;
  return { map, events, container };
}

it("uses the active trip visit number and selects the original visit from the chooser", () => {
  const { map, container } = mapFixture();
  const onSelect = vi.fn();
  const props = { map, points: visits, onSelect, scope: "trip", visible: true } as const;
  const { rerender } = render(<RouteMap {...props} activeId={null} />);
  const trigger = within(container).getByRole("button", { name: "Visit 1, Tokyo, 2 additional visits" });
  expect(trigger.textContent).toBe("1+2");
  expect(within(container).getAllByRole("button")).toHaveLength(2);

  rerender(<RouteMap {...props} activeId="tokyo-return" />);
  expect(trigger.textContent).toBe("3+2");
  expect(trigger.closest(".route-map-marker")?.classList.contains("is-active")).toBe(true);
  expect(trigger.getAttribute("aria-label")).toBe("Visit 3, Tokyo, 2 additional visits");
  fireEvent.click(trigger);
  expect(onSelect).not.toHaveBeenCalled();
  const chooser = screen.getByRole("dialog", { name: "Visits at Tokyo" });
  expect(trigger.getAttribute("aria-controls")).toBe(chooser.id);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const options = within(chooser).getAllByRole("button");
  expect(options.map((option) => option.querySelector(".route-map-number")?.textContent)).toEqual(["1", "3", "4"]);
  expect(options[0].textContent).toContain("Tokyo");
  expect(options[1].textContent).toContain("26 Dec to 2 Jan");
  expect(options[1].getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(options[0]);

  fireEvent.click(options[2]);
  expect(onSelect).toHaveBeenLastCalledWith("tokyo-last");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(within(container).getByRole("button", { name: "Visit 2, Kyoto" }));
  expect(onSelect).toHaveBeenLastCalledWith("kyoto");
});

it("keeps the chooser inside a narrow map and dismisses it on escape, outside interaction, movement and view change", () => {
  const { map, events, container } = mapFixture();
  const props = { map, points: visits, activeId: null, onSelect: vi.fn(), visible: true };
  const { rerender } = render(<RouteMap {...props} scope="trip" />);
  const trigger = within(container).getByRole("button", { name: /additional visits/ });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(206, 253, 44, 30));
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(224);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(132);

  fireEvent.click(trigger);
  const chooser = screen.getByRole("dialog");
  expect(chooser.style.left).toBe("8px");
  expect(chooser.style.top).toBe("93px");
  expect(chooser.style.maxWidth).toBe("224px");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);

  fireEvent.click(trigger);
  fireEvent.pointerDown(container);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(trigger);
  events.fire("movestart");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(trigger);
  rerender(<RouteMap {...props} scope="day" />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(container).getAllByRole("button", { name: /Stop/ })).toHaveLength(4);
  fireEvent.click(within(container).getByRole("button", { name: "Stop 3, Tokyo" }));
  expect(props.onSelect).toHaveBeenCalledWith("tokyo-return");
});
