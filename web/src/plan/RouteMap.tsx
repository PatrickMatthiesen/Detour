import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import maplibregl, { type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import type { RoutePoint } from "./route";
import {
  groupRouteVisits,
  longitudeNear,
  routeBounds,
  routeLines,
  routePosition,
  type RoutePinGroup,
} from "./route-map-geometry";
import { placeRouteLabels, placeRoutePins } from "./route-map-labels";
import "maplibre-gl/dist/maplibre-gl.css";
import "./RouteMap.css";

type RouteMapProps = {
  points: RoutePoint[];
  activeId: string | null;
  onSelect: (id: string) => void;
  scope: "trip" | "day";
};

type RouteMarker = ReturnType<typeof makeMarker>;
type MapStatus = "loading" | "ready" | "failed";

const styleUrl = "https://tiles.openfreemap.org/styles/positron";
const routeSource = "detour-planned-order";
const labelObstacles = ".maplibregl-ctrl, .route-map-notice";

function subscribeToConnection(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

function isOffline() {
  return navigator.onLine === false;
}

function routeStyle(style: StyleSpecification): StyleSpecification {
  return {
    ...style,
    // Keep the basemap quiet around the numbered stops. Positron draws road
    // numbers and dense neighbourhood labels over the itinerary at city zoom.
    layers: style.layers.filter(layer => !(layer.type === "symbol"
      && (layer["source-layer"] === "transportation_name" || layer.id === "label_other")))
    .map((layer) => {
      const sourceLayer = "source-layer" in layer ? layer["source-layer"] : undefined;
      if (layer.type === "symbol" && sourceLayer === "place") {
        return { ...layer, paint: { ...layer.paint, "text-opacity": 0.62 } };
      }
      if (layer.type === "background") {
        return { ...layer, paint: { ...layer.paint, "background-color": "#f5f1e8" } };
      }
      if (layer.type === "fill" && sourceLayer === "water") {
        return { ...layer, paint: { ...layer.paint, "fill-color": "#bbd9e3" } };
      }
      const greenLandcover = sourceLayer === "landcover" && /grass|wood/.test(layer.id);
      if (layer.type === "fill" && (sourceLayer === "park" || greenLandcover)) {
        return { ...layer, paint: { ...layer.paint, "fill-color": "#d8e3cb" } };
      }
      if (layer.type === "line" && sourceLayer === "transportation" && layer.id.startsWith("highway")) {
        const color = layer.id.includes("casing") ? "#e3dbca" : "#fffcf6";
        return { ...layer, paint: { ...layer.paint, "line-color": color } };
      }
      return layer;
    }),
  };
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

function makeMarker(
  map: maplibregl.Map,
  group: RoutePinGroup,
  select: (id: string) => void,
  reveal: () => void,
  layout: () => void,
) {
  const element = document.createElement("div");
  element.className = "route-map-marker";
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", group.visits.length > 1 ? "Stops at this location" : "Route stop");
  element.style.setProperty("--route-map-columns", String(Math.min(group.visits.length, 4)));

  const label = document.createElement("span");
  label.className = "route-map-marker-name";
  label.textContent = group.visits[0].name;
  label.setAttribute("aria-hidden", "true");

  let activeName = group.visits[0].name;
  let hoveredName: string | undefined;
  let focusedName: string | undefined;
  let isActive = false;
  const updateName = () => {
    const name = hoveredName ?? focusedName ?? activeName;
    if (label.textContent !== name) label.textContent = name;
  };
  const buttons = group.visits.map(({ id, name, number }) => {
    const button = document.createElement("button");
    button.className = "route-map-number";
    button.type = "button";
    button.textContent = String(number);
    button.setAttribute("aria-label", `Stop ${number}, ${name}`);
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => select(id));
    button.addEventListener("pointerenter", () => {
      hoveredName = name;
      updateName();
      layout();
    });
    button.addEventListener("pointerleave", () => {
      hoveredName = undefined;
      updateName();
      layout();
    });
    button.addEventListener("focus", () => {
      focusedName = name;
      updateName();
      layout();
      if (button.matches(":focus-visible")) reveal();
    });
    button.addEventListener("blur", () => {
      focusedName = undefined;
      updateName();
      layout();
    });
    element.append(button);
    return button;
  });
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
      const index = group.visits.findIndex((visit) => visit.id === id);
      isActive = index >= 0;
      activeName = group.visits[index]?.name ?? group.visits[0].name;
      updateName();
      element.classList.toggle("is-active", isActive);
      buttons.forEach((button, buttonIndex) => {
        button.setAttribute("aria-pressed", String(buttonIndex === index));
      });
      return isActive;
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
  markers.forEach(({ label, setOffset }, index) => {
    const pin = pins[index];
    setOffset(pin.x - projected[index].x, pin.y - projected[index].y);
    const placement = placements[index];
    label.style.visibility = placement ? "visible" : "hidden";
    if (!placement) return;
    label.style.setProperty("--route-map-label-x", `${placement.x - pin.x}px`);
    label.style.setProperty("--route-map-label-y", `${placement.y - pin.y}px`);
  });
}

export default function RouteMap({ points, activeId, onSelect, scope }: RouteMapProps) {
  const section = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<RouteMarker[]>([]);
  const layoutRef = useRef<(() => void) | null>(null);
  const isOverview = useRef(true);
  const fittedKey = useRef<string | null>(null);
  const [status, setStatus] = useState<MapStatus>("loading");
  const [tileError, setTileError] = useState(false);

  const visits = useMemo(() => points.map((point, index) => ({ ...point, number: index + 1 })), [points]);
  const groups = useMemo(() => groupRouteVisits(visits), [visits]);
  const bounds = useMemo(() => routeBounds(groups), [groups]);
  const lines = useMemo(() => routeLines(points), [points]);
  const fitKey = bounds ? `${scope}:${groups.map(({ coordinates }) => coordinates.join(",")).sort().join("|")}` : null;
  const latest = useRef({ onSelect, bounds, fitKey, scope, lines });
  latest.current = { onSelect, bounds, fitKey, scope, lines };
  const hasLocations = groups.length > 0;
  const offline = useSyncExternalStore(subscribeToConnection, isOffline);
  const canLoadMap = hasLocations && !offline;

  function fitRoute(map: maplibregl.Map) {
    const { bounds, fitKey, scope } = latest.current;
    const container = map.getContainer();
    if (!bounds || !container.clientWidth || !container.clientHeight) return;
    const maxZoom = scope === "day" ? 14 : 9;
    const [southwest, northeast] = bounds;
    if (southwest[0] === northeast[0] && southwest[1] === northeast[1]) {
      map.jumpTo({ center: southwest, zoom: maxZoom });
    } else {
      map.fitBounds(bounds, { padding: mapInsets(container), maxZoom, duration: 0 });
    }
    fittedKey.current = fitKey;
    isOverview.current = true;
  }

  useEffect(() => {
    setStatus("loading");
    setTileError(false);
    const container = host.current;
    if (!container || !canLoadMap) return;
    fittedKey.current = null;
    isOverview.current = true;

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container,
        attributionControl: { compact: true },
        dragRotate: false,
        touchPitch: false,
        maxPitch: 0,
        cooperativeGestures: true,
      });
    } catch {
      setStatus("failed");
      return;
    }
    mapRef.current = map;
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.getCanvas().setAttribute("aria-label", "Interactive route map");

    let styleReceived = false;
    let basemapLoaded = false;
    let firstRender = false;
    const timeout = window.setTimeout(() => setStatus("failed"), 15000);
    map.on("error", (event) => {
      if (!styleReceived) setStatus("failed");
      else if ("sourceId" in event && event.sourceId !== routeSource) setTileError(true);
    });
    map.on("sourcedata", (event) => {
      if (event.sourceId !== routeSource && event.tile) basemapLoaded = true;
    });
    map.on("webglcontextlost", () => setStatus("failed"));
    map.on("webglcontextrestored", () => {
      if (basemapLoaded) setStatus(firstRender ? "ready" : "loading");
    });
    map.on("load", () => {
      firstRender = true;
      window.clearTimeout(timeout);
      setStatus(basemapLoaded ? "ready" : "failed");
    });
    map.on("movestart", (event) => {
      if (event.originalEvent) isOverview.current = false;
    });
    const resize = new ResizeObserver(() => map.resize());
    resize.observe(container);
    map.on("resize", () => {
      if (isOverview.current) fitRoute(map);
    });

    fitRoute(map);
    map.setStyle(styleUrl, {
      transformStyle: (_, style) => {
        styleReceived = true;
        const styled = routeStyle(style);
        styled.sources = {
          ...styled.sources,
          [routeSource]: { type: "geojson", data: latest.current.lines, tolerance: 0.15 },
        };
        styled.layers.push(
          {
            id: `${routeSource}-halo`,
            source: routeSource,
            type: "line",
            layout: { "line-cap": "round" },
            paint: {
              "line-color": "#fffaf1",
              "line-width": 5,
              "line-opacity": 0.85,
              "line-dasharray": [1.2, 1.05],
            },
          },
          {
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
          },
        );
        return styled;
      },
    });
    return () => {
      window.clearTimeout(timeout);
      resize.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, [canLoadMap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !fitKey || fittedKey.current === fitKey) return;
    fitRoute(map);
  }, [fitKey]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    map.getSource<GeoJSONSource>(routeSource)?.setData(lines);
  }, [lines, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !section.current || status !== "ready") return;
    const obstacles = section.current.querySelectorAll(labelObstacles);
    const layout = () => layoutMarkers(map, markers, obstacles);
    const markers = groups.map((group) => {
      const entry: RouteMarker = makeMarker(map, group, (id) => latest.current.onSelect(id), () => {
        if (showMarker(map, entry)) isOverview.current = false;
      }, layout);
      return entry;
    });
    markersRef.current = markers;
    layoutRef.current = layout;
    const move = map.on("move", layout);
    const resize = map.on("resize", layout);
    const measure = new ResizeObserver(layout);
    obstacles.forEach((element) => measure.observe(element));
    markers.forEach(({ element, label }) => {
      measure.observe(element);
      measure.observe(label);
    });
    layout();
    return () => {
      measure.disconnect();
      move.unsubscribe();
      resize.unsubscribe();
      markers.forEach(({ marker }) => marker.remove());
      markersRef.current = [];
      layoutRef.current = null;
    };
  }, [canLoadMap, groups, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || status !== "ready") return;
    let activeMarker: RouteMarker | undefined;
    for (const marker of markersRef.current) {
      if (marker.setActive(activeId)) activeMarker = marker;
    }
    layoutRef.current?.();
    if (activeMarker && showMarker(map, activeMarker)) isOverview.current = false;
  }, [activeId, groups, status]);

  const missingCount = visits.filter((visit) => !routePosition(visit.coordinates)).length;
  const showFallback = !canLoadMap || status === "failed";
  const unavailable = offline ? "Map unavailable offline." : "Map unavailable.";
  const notice = status === "loading" ? "Loading map…" : tileError ? "Some map details are unavailable." : null;
  return (
    <section ref={section} className="route-map" aria-label={scope === "trip" ? "Trip route map" : "Day route map"}>
      {canLoadMap && <div ref={host} className="route-map-canvas" hidden={showFallback} />}
      {showFallback ? (
        <div className="route-map-fallback">
          <p role="status">{hasLocations ? unavailable : visits.length ? "These stops have no map locations." : "No stops planned."}</p>
          {visits.length > 0 && (
            <ol aria-label="Planned stops">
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
      ) : (
        <>
          <p className="route-map-notice" role="status" hidden={!notice}>{notice}</p>
          <div className="route-map-legend">
            <span className="route-map-dash" aria-hidden="true" />
            <p><strong>Planned order only</strong>{scope === "trip" && <span>Approximate city centers</span>}</p>
            {missingCount > 0 && <p className="route-map-missing">{missingCount} {missingCount === 1 ? "stop" : "stops"} without a map location.</p>}
          </div>
        </>
      )}
    </section>
  );
}
