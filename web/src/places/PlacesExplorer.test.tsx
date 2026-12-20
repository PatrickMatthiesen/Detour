// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TripEditingContext } from "../trip-editing";
import type { TripWorkspace } from "../trip-workspace";
import type { TripSnapshot } from "../types";
import { EditPlaceModal } from "./PlaceModals";
import { PlacesExplorer } from "./PlacesExplorer";
import type { PlacesSearch } from "./places-search";

const navigate = vi.fn();
let search: PlacesSearch;
const mapProps = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  useSearch: () => search,
  useNavigate: () => navigate,
}));

vi.mock("../map/design-map", () => ({
  DesignMap: (props: unknown) => {
    mapProps(props);
    return <div data-testid="map"><button type="button">Zoom in</button></div>;
  },
}));

const trip: TripSnapshot = {
  version: 1,
  trip: { id: "drawer-test", name: "Japan", startDate: "2041-05-01", endDate: "2041-05-03" },
  places: [
    { id: "museum", name: "Garden museum", city: "Kyoto", category: "Culture", area: "Higashiyama",
      photo: { kind: "place", id: "garden", url: "/api/places/museum/photo?v=garden", sourceUrl: null, caption: null } },
    { id: "market", name: "Food market", city: "Kyoto", category: "Food", area: "Nishiki" },
    { id: "park", name: "City park", city: "Tokyo", category: "Nature" },
  ],
  stays: [{ id: "kyoto", city: "Kyoto", checkIn: "2041-05-01", checkOut: "2041-05-03" }],
  bookings: [{ id: "flight", kind: "flight", title: "Flight to Japan", status: "confirmed" }],
  activities: [],
  travelLegs: [],
  tasks: [],
  packingItems: [],
};

const props = { trip, selected: new Set<string>(), toggle: vi.fn(), loading: false, error: "" };
const workspace: TripWorkspace = {
  planning: true, level: "day", visits: [], stops: [], date: "2041-05-01", city: "Kyoto",
  visitId: null, activeId: null, showSaved: true, fitKey: 0, revealKey: 0, placeId: null,
  setLevel: vi.fn(), setShowSaved: vi.fn(), selectVisit: vi.fn(), selectStop: vi.fn(),
  selectDate: vi.fn(), selectPlace: vi.fn(), clearPlace: vi.fn(),
};

let resizeWorkspace: (width: number, height: number) => void;

beforeEach(() => {
  search = { city: "Kyoto" };
  vi.clearAllMocks();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify(["Tokyo", "Kyoto"]),
    setItem: vi.fn(),
  });
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) {
      resizeWorkspace = (width, height) => {
        callback([{ contentRect: { width, height } } as ResizeObserverEntry], this);
      };
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("PointerEvent", class extends MouseEvent { pointerId = 1; });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("resizes the sidebar by pointer and keyboard and reserves map width", () => {
  const view = render(<PlacesExplorer {...props} />);
  const workspaceElement = view.container.querySelector<HTMLElement>(".d4-drawer-workspace")!;
  const separator = screen.getByRole("separator", { name: "Resize places panel" });
  expect(screen.getByRole("main").hasAttribute("inert")).toBe(false);
  separator.setPointerCapture = vi.fn();

  expect(workspaceElement.style.getPropertyValue("--sidebar-width")).toBe("400px");
  fireEvent.keyDown(separator, { key: "ArrowRight" });
  expect(separator.getAttribute("aria-valuenow")).toBe("424");

  fireEvent.pointerDown(separator, { button: 0, clientX: 424 });
  fireEvent.pointerMove(separator, { clientX: 500 });
  fireEvent.pointerUp(separator, { clientX: 500 });
  expect(separator.getAttribute("aria-valuenow")).toBe("500");

  act(() => resizeWorkspace(680, 600));
  expect(separator.getAttribute("aria-valuemax")).toBe("360");
  expect(workspaceElement.style.getPropertyValue("--sidebar-width")).toBe("360px");

  fireEvent.keyDown(separator, { key: "Home" });
  expect(separator.getAttribute("aria-valuenow")).toBe("280");

  fireEvent.click(screen.getByRole("button", { name: "Collapse places panel" }));
  expect(workspaceElement.classList.contains("is-collapsed")).toBe(true);
  expect(screen.queryByRole("separator")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Expand places panel" }));
  expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe("280");

  fireEvent.click(screen.getByRole("button", { name: "Collapse places panel" }));
  view.rerender(<PlacesExplorer {...props} workspace={workspace} planPanel={<p>Day plan</p>} />);
  expect(workspaceElement.classList.contains("is-collapsed")).toBe(false);
  expect(screen.getByRole("separator", { name: "Resize plan panel" }).getAttribute("aria-valuenow")).toBe("280");
});

it("reopens the mobile sheet on tab or reveal changes and passes the workspace to the same map", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  search.place = "museum";
  const view = render(<PlacesExplorer {...props} />);
  const map = screen.getByTestId("map");
  const content = view.container.querySelector("#places-panel-content")!;
  const workspaceElement = view.container.querySelector<HTMLElement>(".d4-drawer-workspace")!;
  const placesHandle = screen.getByRole("button", { name: "Resize places panel" });
  expect(mapProps.mock.lastCall?.[0]).toMatchObject({ focusedPlaceId: "museum", bottomInset: 0, leftInset: 0 });

  placesHandle.focus();
  fireEvent.keyDown(placesHandle, { key: "Home" });
  expect(document.activeElement).toBe(placesHandle);
  expect(content.hasAttribute("inert")).toBe(true);
  expect(workspaceElement.style.getPropertyValue("--sheet-height")).toBe("52px");

  view.rerender(<PlacesExplorer {...props} workspace={workspace} planPanel={<p>Day plan</p>} />);
  expect(screen.getByTestId("map")).toBe(map);
  expect(mapProps.mock.lastCall?.[0].workspace).toBe(workspace);
  expect(mapProps.mock.lastCall?.[0]).toMatchObject({ focusedPlaceId: undefined, bottomInset: 0, leftInset: 0 });
  expect(screen.getByText("Day plan").closest(".detour-plan-shell")?.parentElement).toBe(content);
  expect(screen.queryByText("Route summary", { exact: false })).toBeNull();
  expect(content.hasAttribute("inert")).toBe(false);

  const planHandle = screen.getByRole("button", { name: "Resize plan panel" });
  expect(planHandle.textContent).toBe("Plan");
  planHandle.setPointerCapture = vi.fn();
  fireEvent.pointerDown(planHandle, { button: 0, clientY: 300 });
  fireEvent.pointerMove(planHandle, { clientY: 550 });
  fireEvent.pointerUp(planHandle, { clientY: 550 });
  fireEvent.click(planHandle, { detail: 1 });
  expect(content.hasAttribute("inert")).toBe(true);

  view.rerender(<PlacesExplorer {...props} workspace={{ ...workspace, revealKey: 1 }} planPanel={<p>Day plan</p>} />);
  expect(workspaceElement.style.getPropertyValue("--sheet-height")).toBe("300px");
  expect(content.hasAttribute("inert")).toBe(false);
  expect(navigate).not.toHaveBeenCalled();
});

it("covers the mobile map at the full snap and restores the same controls at half and collapsed snaps", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const view = render(<PlacesExplorer {...props} />);
  const workspaceElement = view.container.querySelector<HTMLElement>(".d4-drawer-workspace")!;
  const map = screen.getByRole("main");
  const zoom = screen.getByRole("button", { name: "Zoom in" });
  const handle = screen.getByRole("button", { name: "Resize places panel" });

  act(() => resizeWorkspace(390, 601.5));
  handle.focus();
  fireEvent.keyDown(handle, { key: "End" });
  expect(workspaceElement.style.getPropertyValue("--sheet-height")).toBe("601.5px");
  expect(zoom.closest("[inert]")).toBe(map);
  expect(document.activeElement).toBe(handle);

  fireEvent.keyDown(handle, { key: "ArrowDown" });
  expect(workspaceElement.style.getPropertyValue("--sheet-height")).toBe("301px");
  expect(zoom.closest("[inert]")).toBeNull();
  expect(screen.getByRole("button", { name: "Zoom in" })).toBe(zoom);

  fireEvent.keyDown(handle, { key: "End" });
  fireEvent.keyDown(handle, { key: "Home" });
  expect(workspaceElement.style.getPropertyValue("--sheet-height")).toBe("52px");
  expect(zoom.closest("[inert]")).toBeNull();
  expect(screen.getByRole("button", { name: "Zoom in" })).toBe(zoom);
});

it.each([
  { width: 390, height: 600, narrow: true, shortPhone: false },
  { width: 844, height: 230, narrow: false, shortPhone: true },
  { width: 844, height: 230, narrow: false, shortPhone: false },
])("fits the embedded editor to the drawer at $width × $height with short phone $shortPhone",
  ({ width, height, narrow, shortPhone }) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 640px)" ? narrow : shortPhone,
      addEventListener() {},
      removeEventListener() {},
    }));
    search.place = "museum";
    const saved = vi.fn();
    const view = render(<PlacesExplorer {...props} renderEdit={(place, close) =>
      <EditPlaceModal embedded place={place} onClose={close} onSave={updated => {
        saved(updated);
        close();
      }} />
    } />);
    act(() => resizeWorkspace(width, height));
    const workspaceElement = view.container.querySelector<HTMLElement>(".d4-drawer-workspace")!;
    const zoom = screen.getByRole("button", { name: "Zoom in" });
    expect(workspaceElement.classList.contains("is-mobile")).toBe(narrow);

    fireEvent.click(screen.getByRole("button", { name: "Edit place" }));
    const usesSheet = narrow || shortPhone;
    expect(workspaceElement.classList.contains("is-mobile")).toBe(usesSheet);
    expect(workspaceElement.style.getPropertyValue("--sheet-height")).toBe(`${usesSheet ? height : height / 2}px`);
    expect(!!zoom.closest("[inert]")).toBe(usesSheet);
    expect(view.container.querySelector(".d4-sheet-handle") === null).toBe(usesSheet);

    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Updated museum" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: "museum", name: "Updated museum" }));
    expect(workspaceElement.classList.contains("is-mobile")).toBe(narrow);
    expect(workspaceElement.style.getPropertyValue("--sheet-height")).toBe(`${height / 2}px`);
    expect(zoom.closest("[inert]")).toBeNull();
    expect(screen.getByRole("button", { name: "Zoom in" })).toBe(zoom);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back to places" }));
  });

it("retains compact browsing, detail focus, editing gates, and route data", () => {
  const onAdd = vi.fn();
  const onEdit = vi.fn();
  const renderPlaces = () => <TripEditingContext.Provider value={{ canEdit: false, reason: "Offline" }}>
    <PlacesExplorer {...props} onAdd={onAdd} onEdit={onEdit} />
  </TripEditingContext.Provider>;
  const view = render(renderPlaces());

  expect((screen.getByRole("combobox", { name: "City" }) as HTMLSelectElement).value).toBe("Kyoto");
  expect(screen.getByRole("option", { name: "Tokyo" }).closest("optgroup")?.label).toBe("Recent cities");
  expect(screen.getByRole("combobox", { name: "Place category" })).toBeDefined();
  expect(screen.getByText("Higashiyama")).toBeDefined();
  expect(view.container.querySelectorAll(".d4-place-row img")).toHaveLength(1);
  fireEvent.error(view.container.querySelector(".d4-place-row img")!);
  expect(view.container.querySelector(".d4-place-row img")).toBeNull();

  const add = screen.getByRole("button", { name: "Add place" }) as HTMLButtonElement;
  const choose = screen.getByRole("button", { name: "Choose Garden museum" }) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  expect(choose.disabled).toBe(true);

  const row = screen.getByRole("button", { name: "View Garden museum" });
  fireEvent.click(row);
  expect(navigate.mock.lastCall?.[0].search(search)).toEqual({ city: "Kyoto", place: "museum" });
  search = { ...search, place: "museum" };
  view.rerender(renderPlaces());
  const back = screen.getByRole("button", { name: "Back to places" });
  const edit = screen.getByRole("button", { name: "Edit place" }) as HTMLButtonElement;
  expect(document.activeElement).toBe(back);
  expect(edit.disabled).toBe(true);
  expect(screen.getByRole("button", { name: "Enlarge photo of Garden museum" })).toBeDefined();

  fireEvent.click(back);
  search = { ...search, place: undefined };
  view.rerender(renderPlaces());
  expect(document.activeElement).toBe(row);

  const summary = screen.getByText("Route summary");
  expect(summary.closest("details")?.open).toBe(false);
  fireEvent.click(summary);
  expect(summary.closest("details")?.open).toBe(true);
  expect(screen.getByText("Accommodation by stay")).toBeDefined();
  expect(screen.getByText("Flights: 1 confirmed")).toBeDefined();
});
