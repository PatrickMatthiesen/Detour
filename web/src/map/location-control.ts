import type { IControl } from "maplibre-gl";
import maplibregl from "maplibre-gl";

export function locationControl(
  offset: () => [number, number],
  report: (message: string | null) => void,
): IControl {
  const location = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 },
    trackUserLocation: true,
    showUserLocation: true,
    showAccuracyCircle: true,
    fitBoundsOptions: { maxZoom: 15, get offset() { return offset(); } },
  });
  location.on("geolocate", () => report(null));
  location.on("trackuserlocationstart", () => report(null));
  location.on("error", (error: GeolocationPositionError) => report(
    error.code === 1
      ? "Location access was denied. Allow location in your browser settings, then reload."
      : error.code === 3
        ? "Finding your location timed out. Turn location tracking off and on to retry."
        : "Your location is unavailable. Check your device location settings.",
  ));
  return {
    onAdd(map) {
      const group = location.onAdd(map);
      const request = document.createElement("button");
      request.type = "button";
      request.className = "maplibregl-ctrl-geolocate dk-location-request";
      request.setAttribute("aria-label", "Find my location");
      request.title = "Find my location";
      const icon = document.createElement("span");
      icon.className = "maplibregl-ctrl-icon";
      icon.setAttribute("aria-hidden", "true");
      request.append(icon);
      // MapLibre disables its button when permission was already denied.
      // Keep a request available so the user can see how to recover.
      request.addEventListener("click", () => {
        if (window.isSecureContext && navigator.geolocation) location.trigger();
        else report("Location requires HTTPS and a browser with location support.");
      });
      group.append(request);
      return group;
    },
    onRemove() {
      location.onRemove();
    },
  };
}
