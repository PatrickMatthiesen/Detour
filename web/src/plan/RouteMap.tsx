import { useEffect, useId, useMemo, useRef } from "react";
import maplibregl, { type GeoJSONSource } from "maplibre-gl";
import { shortDate } from "../format";
import type { RoutePoint, RouteVisit } from "./route";
import {
  groupRouteVisits,
  longitudeNear,
  routeLines,
  routePosition,
  type RoutePinGroup,
} from "./route-map-geometry";
import { placeRouteLabels, placeRoutePins } from "./route-map-labels";
import "./RouteMap.css";

type RouteMapProps = {
  map: maplibregl.Map | null;
  points: (RoutePoint & Partial<Pick<RouteVisit, "checkIn" | "checkOut">>)[];
  activeId: string | null;
  onSelect: (id: string) => void;
  scope: "trip" | "day";
  visible: boolean;
  fallback?: string;
  revealKey?: number;
  revealSelection?: boolean;
};

type RouteMarker = ReturnType<typeof makeMarker>;

export const routeSource = "detour-planned-order";
const labelObstacles = ".maplibregl-ctrl, .dk-map-tools, .dk-map-key, .dk-location-error, .dk-map-notice, .route-map-legend";

export function addRouteLayers(map: maplibregl.Map) {
  map.addSource(routeSource, { type: "geojson", data: routeLines([]) });
  map.addLayer({
    id: routeSource + "-halo",
    source: routeSource,
    type: "line",
    layout: { "line-cap": "round" },
    paint: {
      "line-color": "#fffaf1",
      "line-width": 5,
      "line-opacity": 0.85,
      "line-dasharray": [1.2, 1.05],
    },
  }, "dk-dots");
  map.addLayer({
    id: routeSource,
    source: routeSource,
    type: "line",
    layout: { "line-cap": "round" },
    paint: {
      "line-color": "#b9422e",
      "line-width": 2.4,
      "line-opacity": 0.9,
      "line-dasharray": [2.5, 2.2],
    },
  }, "dk-dots");
}

function mapInsets({ clientWidth, clientHeight }: HTMLElement) {
  const side = Math.min(86, Math.floor(clientWidth * 0.21));
  return {
    top: Math.min(54, Math.floor(clientHeight * 0.19)),
    bottom: Math.min(80, Math.floor(clientHeight * 0.28)),
    left: side,
    right: side,
  };
}

function showMarker(map: maplibregl.Map, marker: RouteMarker): boolean {
  const canvas = map.getContainer();
  const { top, bottom, left, right } = mapInsets(canvas);
  const [lng, lat] = marker.group.coordinates;
  const { x, y } = map.project([longitudeNear(lng, map.getCenter().lng), lat]).add(marker.marker.getOffset());
  const dx = x - Math.min(canvas.clientWidth - right, Math.max(left, x));
  const dy = y - Math.min(canvas.clientHeight - bottom, Math.max(top, y));
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return false;

  map.panBy([dx, dy], { duration: 300 });
  return true;
}

function positionVisitChooser(container: HTMLElement, trigger: HTMLButtonElement, chooser: HTMLElement) {
  const bounds = container.getBoundingClientRect();
  const pin = trigger.getBoundingClientRect();
  const gap = 8;
  const left = Math.max(bounds.left, 0) + gap;
  const right = Math.min(bounds.right, window.innerWidth) - gap;
  const top = Math.max(bounds.top, 0) + gap;
  const attribution = container.querySelector(".maplibregl-ctrl-attrib")?.getBoundingClientRect();
  const bottom = Math.min(bounds.bottom, window.innerHeight, attribution?.height ? attribution.top : Infinity) - gap;

  chooser.style.maxWidth = `${Math.max(0, right - left)}px`;
  chooser.style.maxHeight = `${Math.max(0, Math.min(232, bottom - top))}px`;
  const { offsetWidth, offsetHeight } = chooser;
  const legend = container.parentElement?.querySelector(".route-map-legend")?.getBoundingClientRect();
  const below = Math.min(bottom, legend?.top ?? bottom) - pin.bottom - gap;
  const above = pin.top - gap - top;
  const preferredTop = offsetHeight <= below || below > above
    ? pin.bottom + gap
    : pin.top - gap - offsetHeight;
  const preferredLeft = (pin.left + pin.right - offsetWidth) / 2;
  chooser.style.left = `${Math.max(left, Math.min(preferredLeft, right - offsetWidth)) - bounds.left}px`;
  chooser.style.top = `${Math.max(top, Math.min(preferredTop, bottom - offsetHeight)) - bounds.top}px`;
}

function openVisitChooser(
  map: maplibregl.Map,
  trigger: HTMLButtonElement,
  id: string,
  visits: RoutePinGroup["visits"],
  name: string,
  activeId: string | null,
  select: (id: string) => void,
  onClose: (restoreFocus: boolean) => void,
) {
  const chooser = document.createElement("div");
  chooser.className = "route-map-visit-chooser";
  chooser.id = id;
  chooser.setAttribute("role", "dialog");
  chooser.setAttribute("aria-label", `Visits at ${name}`);

  const options = visits.map(({ id: visitId, number, name, checkIn, checkOut }) => {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "route-map-visit-option";
    const badge = document.createElement("span");
    badge.className = "route-map-number";
    badge.textContent = String(number);
    const details = document.createElement("span");
    details.className = "route-map-visit-details";
    details.textContent = name;
    const dates = [checkIn, checkOut].filter((date): date is string => !!date)
      .map((date) => Number.isFinite(Date.parse(`${date.slice(0, 10)}T12:00:00Z`)) ? shortDate(date) : date);
    if (dates.length) {
      const dateLabel = document.createElement("small");
      dateLabel.textContent = dates.join(" to ");
      details.append(dateLabel);
    }
    option.append(badge, details);
    option.addEventListener("click", () => {
      dismiss(true);
      select(visitId);
    });
    chooser.append(option);
    return { option, visitId };
  });
  const setActive = (selectedId: string | null) => {
    options.forEach(({ option, visitId }) => option.setAttribute("aria-current", String(visitId === selectedId)));
  };
  const dismissOutside = (event: Event) => {
    if (event.target !== trigger && !trigger.contains(event.target as Node)
      && !chooser.contains(event.target as Node)) dismiss();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    dismiss(true);
  };
  const dismissOnMove = () => dismiss(chooser.contains(document.activeElement));
  const subscriptions = [map.on("movestart", dismissOnMove), map.on("resize", dismissOnMove)];

  function dismiss(restoreFocus = false) {
    document.removeEventListener("pointerdown", dismissOutside, true);
    document.removeEventListener("focusin", dismissOutside);
    document.removeEventListener("keydown", escape, true);
    subscriptions.forEach((subscription) => subscription.unsubscribe());
    chooser.remove();
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-controls");
    onClose(restoreFocus);
  }

  const container = map.getContainer();
  container.append(chooser);
  positionVisitChooser(container, trigger, chooser);
  setActive(activeId);
  trigger.setAttribute("aria-controls", id);
  trigger.setAttribute("aria-expanded", "true");
  document.addEventListener("pointerdown", dismissOutside, true);
  document.addEventListener("focusin", dismissOutside);
  document.addEventListener("keydown", escape, true);
  options[0].option.focus({ preventScroll: true });
  return { dismiss, setActive };
}

function makeMarker(
  map: maplibregl.Map,
  group: RoutePinGroup,
  scope: "trip" | "day",
  chooserId: string,
  select: (id: string) => void,
  reveal: () => void,
  layout: () => void,
) {
  const element = document.createElement("div");
  const repeatedVisit = scope === "trip" && group.visits.length > 1;
  const pinVisits = repeatedVisit ? group.visits.slice(0, 1) : group.visits;
  element.className = "route-map-marker";
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", repeatedVisit ? "Planned visits at this location"
    : group.visits.length > 1 ? "Planned stops at this location" : "Planned stop");
  element.style.setProperty("--route-map-columns", String(Math.min(pinVisits.length, 4)));

  const label = document.createElement("span");
  label.className = "route-map-marker-name";
  label.textContent = group.visits[0].name;
  label.setAttribute("aria-hidden", "true");

  let activeName = group.visits[0].name;
  let hoveredName: string | undefined;
  let focusedName: string | undefined;
  let isActive = false;
  let selectedId: string | null = null;
  let representative = group.visits[0];
  let chooser: ReturnType<typeof openVisitChooser> | undefined;
  let restoringFocus = false;
  const updateName = () => {
    const name = hoveredName ?? focusedName ?? activeName;
    if (label.textContent !== name) label.textContent = name;
  };
  const buttons = pinVisits.map(({ id, name, number }) => {
    const button = document.createElement("button");
    button.className = "route-map-number";
    button.type = "button";
    if (repeatedVisit) {
      button.classList.add("route-map-number-repeated");
      button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute("aria-expanded", "false");
    } else {
      button.textContent = String(number);
      button.setAttribute("aria-label", `${scope === "trip" ? "Visit" : "Stop"} ${number}, ${name}`);
      button.setAttribute("aria-pressed", "false");
    }
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!repeatedVisit) {
        select(id);
      } else if (chooser) {
        chooser.dismiss(true);
      } else {
        chooser = openVisitChooser(map, button, chooserId, group.visits, representative.name, selectedId, select,
          (restoreFocus) => {
            chooser = undefined;
            if (!restoreFocus) return;
            restoringFocus = true;
            button.focus({ preventScroll: true });
            restoringFocus = false;
          });
      }
    });
    button.addEventListener("pointerenter", () => {
      hoveredName = repeatedVisit ? representative.name : name;
      updateName();
      layout();
    });
    button.addEventListener("pointerleave", () => {
      hoveredName = undefined;
      updateName();
      layout();
    });
    button.addEventListener("focus", () => {
      focusedName = repeatedVisit ? representative.name : name;
      updateName();
      layout();
      if (!restoringFocus && button.matches(":focus-visible")) reveal();
    });
    button.addEventListener("blur", () => {
      focusedName = undefined;
      updateName();
      layout();
    });
    element.append(button);
    return button;
  });
  const repeatedNumber = document.createTextNode("");
  if (repeatedVisit) {
    const more = document.createElement("span");
    more.className = "route-map-more";
    more.textContent = `+${group.visits.length - 1}`;
    more.setAttribute("aria-hidden", "true");
    buttons[0].append(repeatedNumber, more);
  }
  element.append(label);

  const marker = new maplibregl.Marker({ element, subpixelPositioning: true })
    .setLngLat(group.coordinates)
    .addTo(map);
  let offset = [0, 0];

  return {
    group, marker, element, label,
    get labelPriority() {
      if (isActive) return 3;
      if (focusedName !== undefined) return 2;
      return hoveredName !== undefined ? 1 : 0;
    },
    setActive(id: string | null) {
      selectedId = id;
      const index = group.visits.findIndex((visit) => visit.id === id);
      isActive = index >= 0;
      representative = group.visits[index] ?? group.visits[0];
      activeName = representative.name;
      if (repeatedVisit) {
        if (hoveredName !== undefined) hoveredName = activeName;
        if (focusedName !== undefined) focusedName = activeName;
        repeatedNumber.data = String(representative.number);
        const more = group.visits.length - 1;
        buttons[0].setAttribute("aria-label",
          `Visit ${representative.number}, ${activeName}, ${more} additional ${more === 1 ? "visit" : "visits"}`);
        buttons[0].setAttribute("aria-current", String(isActive));
        chooser?.setActive(id);
      } else {
        buttons.forEach((button, buttonIndex) => {
          button.setAttribute("aria-pressed", String(buttonIndex === index));
        });
      }
      updateName();
      element.classList.toggle("is-active", isActive);
      return isActive;
    },
    remove() {
      chooser?.dismiss();
      marker.remove();
    },
    setOffset(x: number, y: number) {
      if (x === offset[0] && y === offset[1]) return;
      offset = [x, y];
      marker.setOffset([x, y]);
      element.classList.toggle("is-offset", x !== 0 || y !== 0);
      element.style.setProperty("--route-map-leader-length", `${Math.hypot(x, y)}px`);
      element.style.setProperty("--route-map-leader-angle", `${Math.atan2(-y, -x)}rad`);
    },
  };
}

function layoutMarkers(map: maplibregl.Map, markers: RouteMarker[], obstacles: NodeListOf<Element>) {
  const container = map.getContainer();
  const viewport = { width: container.clientWidth, height: container.clientHeight };
  const { left, top } = container.getBoundingClientRect();
  const blocked = Array.from(obstacles, (element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x: x - left + width / 2, y: y - top + height / 2, width, height };
  }).filter(({ width, height }) => width > 0 && height > 0);
  const projected = markers.map(({ marker, element }) => {
    const { x, y } = map.project(marker.getLngLat());
    return { x, y, width: element.offsetWidth, height: element.offsetHeight };
  });
  const pins = placeRoutePins(projected, blocked, viewport);

  const placements = placeRouteLabels(markers.map(({ label, labelPriority }, index) => ({
    pin: pins[index],
    width: label.offsetWidth,
    height: label.offsetHeight,
    priority: labelPriority,
  })), blocked, viewport);
  markers.forEach(({ element, label, setOffset }, index) => {
    const pin = pins[index];
    setOffset(pin.x - projected[index].x, pin.y - projected[index].y);
    const placement = placements[index];
    label.style.visibility = placement ? "visible" : "hidden";
    const dx = placement ? placement.x - pin.x : 0;
    const dy = placement ? placement.y - pin.y : 0;
    // A shifted name can sit closer to its neighbor than its own button.
    const diagonal = Math.abs(dx) > 8 && Math.abs(dy) > 8;
    element.style.setProperty("--route-map-stem", diagonal ? `${Math.hypot(dx, dy)}px` : "0px");
    if (!placement) return;
    if (diagonal) element.style.setProperty("--route-map-angle", `${Math.atan2(dy, dx)}rad`);
    label.style.setProperty("--route-map-label-x", `${dx}px`);
    label.style.setProperty("--route-map-label-y", `${dy}px`);
  });
}

export default function RouteMap({
  map, points, activeId, onSelect, scope, visible, fallback, revealKey, revealSelection,
}: RouteMapProps) {
  const chooserId = useId();
  const markersRef = useRef<RouteMarker[]>([]);
  const layoutRef = useRef<(() => void) | null>(null);
  const lastRevealKey = useRef(revealKey);
  const latest = useRef(onSelect);
  latest.current = onSelect;

  const visits = useMemo(() => points.map((point, index) => ({ ...point, number: index + 1 })), [points]);
  const groups = useMemo(() => groupRouteVisits(visits), [visits]);
  const lines = useMemo(() => routeLines(visible ? points : []), [points, visible]);

  useEffect(() => {
    map?.getSource<GeoJSONSource>(routeSource)?.setData(lines);
  }, [map, lines]);

  useEffect(() => {
    if (!map || !visible || fallback || !groups.length) return;
    const container = map.getContainer().parentElement;
    if (!container) return;
    const obstacles = () => container.querySelectorAll(labelObstacles);
    const layout = () => layoutMarkers(map, markers, obstacles());
    const markers = groups.map((group, index) => {
      const entry: RouteMarker = makeMarker(map, group, scope, `${chooserId}-visits-${index}`, (id) => latest.current(id), () => {
        showMarker(map, entry);
      }, layout);
      return entry;
    });
    markersRef.current = markers;
    layoutRef.current = layout;
    const move = map.on("move", layout);
    const resize = map.on("resize", layout);
    const measure = new ResizeObserver(layout);
    const observeObstacles = () => obstacles().forEach((element) => measure.observe(element));
    observeObstacles();
    const watchControls = new MutationObserver(() => {
      observeObstacles();
      layout();
    });
    watchControls.observe(container, { childList: true });
    markers.forEach(({ element, label }) => {
      measure.observe(element);
      measure.observe(label);
    });
    layout();
    return () => {
      watchControls.disconnect();
      measure.disconnect();
      move.unsubscribe();
      resize.unsubscribe();
      markers.forEach(({ remove }) => remove());
      markersRef.current = [];
      layoutRef.current = null;
    };
  }, [map, visible, fallback, groups, scope, chooserId]);

  useEffect(() => {
    let activeMarker: RouteMarker | undefined;
    for (const marker of markersRef.current) {
      if (marker.setActive(activeId)) activeMarker = marker;
    }
    layoutRef.current?.();
    if (!revealSelection || revealKey === lastRevealKey.current) return;
    lastRevealKey.current = revealKey;
    if (map && activeMarker) showMarker(map, activeMarker);
  }, [map, activeId, groups, revealKey, revealSelection, visible, fallback, scope]);

  if (!visible) return null;
  const missingCount = visits.filter((visit) => !routePosition(visit.coordinates)).length;

  if (fallback) {
    return (
      <div className="route-map-fallback">
        <p role="status">{fallback}</p>
        {visits.length > 0 && (
          <ol aria-label={scope === "trip" ? "Planned city visits" : "Planned stops"}>
            {visits.map(({ id, name, number }) => (
              <li key={id}>
                <button type="button" className="route-map-fallback-stop" aria-pressed={id === activeId} onClick={() => onSelect(id)}>
                  <span className="route-map-number">{number}</span>{name}
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    );
  }

  return (
    <div className="route-map-legend">
      {visits.length ? (
        <>
          <span className="route-map-dash" aria-hidden="true" />
          <p><strong>Planned order only</strong>{scope === "trip" && <span>Approximate city centers</span>}</p>
          {missingCount > 0 && <p className="route-map-missing">{missingCount} {missingCount === 1 ? "stop" : "stops"} without a map location.</p>}
        </>
      ) : <p>{scope === "trip" ? "No city visits planned." : "No stops planned for this day."}</p>}
    </div>
  );
}
