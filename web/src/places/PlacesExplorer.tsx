import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Hotel,
  Plane,
  Plus,
  Search,
  TrainFront,
} from "lucide-react";
import { shortDate } from "../format";
import { DesignMap } from "../map/design-map";
import { safePlacePhotoUrl } from "../photos/place-photo";
import { defaultCity, useTripToday } from "../plan/current-day";
import PlaceDetails from "../plan/PlaceDetails";
import { MutationButton } from "../trip-editing";
import type { TripWorkspace } from "../trip-workspace";
import type { Place, TripSnapshot } from "../types";
import type { PlacesSearch } from "./places-search";
import { useRecentCities } from "./recent-cities";
import { buildRouteStops, summarizeCityStops, STATUS_COLORS } from "./route-status";
import { usePlacesDrawer } from "./use-places-drawer";
import "./places-explorer.css";
import "./places-drawer.css";

const statusVariables = Object.fromEntries(
  Object.entries(STATUS_COLORS).map(([status, color]) => [`--status-${status}`, color]),
) as CSSProperties;

function stayDate(value: string) {
  try { return shortDate(value); } catch { return "Date needed"; }
}

function PlaceThumbnail({ place }: { place: Place }) {
  const url = place.photo?.kind === "place" ? safePlacePhotoUrl(place.id, place.photo) : null;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!url || failedUrl === url) return null;
  return <img className="d4-card-photo" src={url} alt="" loading="lazy"
    onError={() => setFailedUrl(url)} />;
}

function TransportBookings({ trip }: { trip: TripSnapshot | null }) {
  const groups = [
    { label: "Flights", icon: Plane, kinds: ["flight"] },
    { label: "Other transport", icon: TrainFront, kinds: ["transport", "train", "rail", "bus", "ferry"] },
  ];

  return <section className="d4-transport-summary" aria-label="Transport bookings">
    {groups.map(({ label, icon: Icon, kinds }) => {
      const bookings = trip?.bookings.filter(booking =>
        kinds.includes(booking.kind.trim().toLowerCase()) &&
        !["cancelled", "canceled"].includes(booking.status.trim().toLowerCase())) ?? [];
      const confirmed = bookings.filter(booking => booking.status.trim().toLowerCase() === "confirmed").length;
      const unconfirmed = bookings.length - confirmed;
      const status = !bookings.length ? "saved" : !unconfirmed ? "booked" : confirmed ? "partial" : "picked";
      const counts = bookings.length
        ? `${confirmed} confirmed${unconfirmed ? `, ${unconfirmed} unconfirmed` : ""}`
        : "no bookings recorded";

      return <div key={label} data-status={status}>
        <Icon size={14} aria-hidden="true" />
        <span>{label}: {counts}</span>
      </div>;
    })}
  </section>;
}

type PlacesExplorerProps = {
  trip: TripSnapshot | null;
  selected: Set<string>;
  toggle: (id: string) => void;
  loading: boolean;
  error: string;
  header?: ReactNode;
  onAdd?: () => void;
  onEdit?: (place: Place) => void;
  renderEdit?: (place: Place, onClose: () => void) => ReactNode;
  planPanel?: ReactNode;
  workspace?: TripWorkspace;
};

export function PlacesExplorer({
  trip, selected, toggle, loading, error, header, onAdd, onEdit, renderEdit, planPanel, workspace,
}: PlacesExplorerProps) {
  const planMode = planPanel !== undefined;
  const panelLabel = planMode ? "Plan" : "Places";
  const search = useSearch({ strict: false });
  const navigate = useNavigate();
  const today = useTripToday(trip?.trip.timeZone);
  const city = search.city ?? (trip ? defaultCity(trip, today) : "All cities");
  const recentCities = useRecentCities(trip?.trip.id ?? "preview", planMode ? "" : city);
  const allCities = city === "All" || city === "All cities";
  const category = search.category ?? "All";
  const selectedOnly = search.chosen === true;
  const query = search.q ?? "";
  const focusedId = planMode ? undefined : search.place;
  const focused = trip?.places.find(place => place.id === focusedId);
  const [editing, setEditing] = useState(false);
  const drawer = usePlacesDrawer(editing && !!focused && !!renderEdit);
  const openDrawer = drawer.open;
  const hidden = drawer.mobile ? drawer.snap === "collapsed" : drawer.collapsed;
  const lastCard = useRef<HTMLElement | null>(null);
  const wasShowingDetails = useRef(false);
  const detailBackButton = useRef<HTMLButtonElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const cityPicker = useRef<HTMLSelectElement>(null);

  const updateFilters = (patch: PlacesSearch, replace = false) => {
    void navigate({ to: ".", search: previous => ({ ...previous, ...patch }), replace, resetScroll: false });
  };
  const openPlace = (id: string, trigger?: HTMLElement) => {
    const active = document.activeElement;
    lastCard.current = trigger ?? (active instanceof HTMLElement && active !== document.body ? active : null);
    updateFilters({ place: id });
    openDrawer();
  };
  const closePlace = () => updateFilters({ place: undefined }, true);

  const cityList = useMemo(() => {
    const cities = new Set([
      ...(trip?.places.map(place => place.city) ?? []),
      ...(trip?.stays.map(stay => stay.city) ?? []),
      allCities ? "" : city,
    ].filter(Boolean));
    return [...cities].sort((a, b) => a.localeCompare(b));
  }, [allCities, city, trip]);
  const recentOptions = recentCities.filter(item => cityList.includes(item));
  const otherCities = cityList.filter(item => !recentOptions.includes(item));
  const cityPlacesList = useMemo(
    () => trip?.places.filter(place => allCities || place.city === city) ?? [],
    [allCities, city, trip],
  );
  const categories = useMemo(() => {
    const values = new Set<string>();
    for (const place of cityPlacesList) {
      for (const value of (place.category || "").split(",")) {
        const trimmed = value.trim();
        if (trimmed) values.add(trimmed);
      }
    }
    return [...values].sort((a, b) => a.localeCompare(b));
  }, [cityPlacesList]);
  const places = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return cityPlacesList.filter(place => {
      const matchesCategory = category === "All" ||
        (place.category || "").split(",").map(value => value.trim()).includes(category);
      const matchesSelected = !selectedOnly || selected.has(place.id);
      const matchesSearch = !term ||
        [place.name, place.city, place.area, place.category, place.description]
          .filter(Boolean).join(" ").toLocaleLowerCase().includes(term);
      return matchesCategory && matchesSelected && matchesSearch;
    });
  }, [category, cityPlacesList, query, selected, selectedOnly]);
  const stays = useMemo(() => buildRouteStops(trip), [trip]);
  const cityStatuses = useMemo(() => summarizeCityStops(stays), [stays]);

  const changeCity = (nextCity: string) => {
    updateFilters({ city: nextCity, category: undefined, chosen: undefined, q: undefined, place: undefined });
    openDrawer();
  };
  const clearFilters = () => updateFilters({ category: undefined, chosen: undefined, q: undefined });

  useEffect(openDrawer, [openDrawer, planMode, workspace?.revealKey]);
  useEffect(() => {
    setEditing(false);
    if (focusedId) openDrawer();
  }, [focusedId, openDrawer]);
  useEffect(() => {
    if (planMode || editing) {
      detailBackButton.current = null;
      return;
    }
    if (hidden) return;
    if (focusedId) {
      wasShowingDetails.current = true;
      const back = content.current?.querySelector<HTMLButtonElement>('[aria-label="Back to places"]');
      if (back && back !== detailBackButton.current) {
        back.focus();
        detailBackButton.current = back;
      }
    } else if (wasShowingDetails.current) {
      const previous = lastCard.current;
      if (previous?.isConnected && !previous.closest("[hidden]")) previous.focus({ preventScroll: true });
      else cityPicker.current?.focus({ preventScroll: true });
      lastCard.current = null;
      wasShowingDetails.current = false;
      detailBackButton.current = null;
    }
  }, [planMode, hidden, focusedId, focused?.id, loading, editing]);

  useEffect(() => {
    if (!focusedId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest("dialog")) return;
      if (event.key === "Escape") {
        if (editing) setEditing(false);
        else closePlace();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusedId, editing]);

  return (
    <div className="d4-page" style={statusVariables}>
      {header}
      <div className={`d4-drawer-workspace${drawer.mobile ? " is-mobile" : ""}${drawer.collapsed ? " is-collapsed" : ""}`}
        ref={drawer.workspaceRef} style={drawer.style}>
        <aside className="d4-drawer" aria-label={`${panelLabel} panel`}>
          {!drawer.fullEditor && <button type="button" className="d4-sheet-handle" {...drawer.handle}
            aria-label={`Resize ${panelLabel.toLowerCase()} panel`}
            aria-expanded={drawer.snap !== "collapsed"} aria-controls="places-panel-content">
            <span className="d4-sheet-grip" />
            <span>{focused?.name ?? panelLabel}</span>
          </button>}
          <button type="button" className="d4-panel-toggle" onClick={drawer.toggle}
            aria-expanded={!drawer.collapsed} aria-controls="places-panel-content"
            aria-label={`${drawer.collapsed ? "Expand" : "Collapse"} ${panelLabel.toLowerCase()} panel`}>
            {drawer.collapsed ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
          </button>
          {!drawer.mobile && !drawer.collapsed && <div className="d4-panel-resizer"
            role="separator" aria-orientation="vertical" aria-label={`Resize ${panelLabel.toLowerCase()} panel`}
            aria-controls="places-panel-content" tabIndex={0} {...drawer.resizer} />}
          <div id="places-panel-content" className="d4-panel-content" inert={hidden} ref={content}>
            {planMode ? <div className="detour-plan-shell">{planPanel}</div> : <>
              <div className="d4-browse-view" hidden={!!focusedId}>
                <div className="d4-browse-head">
                  <h1>Places</h1>
                  <div className="d4-head-actions">
                    <button type="button" className="d4-selection-count" aria-pressed={selectedOnly}
                      aria-label={selectedOnly ? "Show all saved places" : "Show places added to trip"}
                      onClick={() => updateFilters({ chosen: selectedOnly ? undefined : true })}>
                      Added to trip ({selected.size})
                    </button>
                    {onAdd && <MutationButton type="button" onClick={onAdd}>
                      <Plus size={15} aria-hidden="true" /> Add place
                    </MutationButton>}
                  </div>
                </div>
                <div className="d4-city-control">
                  <label htmlFor="places-city">City</label>
                  <select id="places-city" ref={cityPicker} value={allCities ? "All" : city}
                    onChange={event => changeCity(event.target.value)}>
                    <option value="All">All cities</option>
                    {!!recentOptions.length && <optgroup label="Recent cities">
                      {recentOptions.map(item => <option key={item} value={item}>{item}</option>)}
                    </optgroup>}
                    {!!otherCities.length && <optgroup label="Other cities">
                      {otherCities.map(item => <option key={item} value={item}>{item}</option>)}
                    </optgroup>}
                  </select>
                </div>
                <div className="d4-filter-toolbar">
                  <label className="d4-search-bar">
                    <Search size={16} aria-hidden="true" />
                    <input type="search" value={query} aria-label="Search saved places" placeholder="Search places"
                      onChange={event => updateFilters({ q: event.target.value || undefined }, true)} />
                  </label>
                  <select value={category} aria-label="Place category"
                    onChange={event => updateFilters({ category: event.target.value === "All" ? undefined : event.target.value })}>
                    <option value="All">All categories</option>
                    {category !== "All" && !categories.includes(category) && <option value={category}>{category}</option>}
                    {categories.map(item => <option key={item} value={item}>{item}</option>)}
                  </select>
                </div>

                {loading && <p className="d4-state">Loading the saved places…</p>}
                {error && <p className="d4-error">{error}</p>}
                {!loading && !error && !cityPlacesList.length && (
                  <p className="d4-state">{allCities ? "No saved places." : `No saved places in ${city}.`}</p>
                )}
                {!!places.length && (
                  <ul className="d4-place-list">
                    {places.map(place => {
                      const isSelected = selected.has(place.id);
                      const placeCategory = place.category?.split(",")[0].trim();
                      return (
                        <li className="d4-place-row" key={place.id} data-category={placeCategory}>
                          <button type="button" className="d4-card-view" onClick={event => openPlace(place.id, event.currentTarget)}
                            aria-label={`View ${place.name}`}>
                            <PlaceThumbnail place={place} />
                            <span className="d4-card-copy">
                              <strong>{place.name}</strong>
                              <span className="d4-card-meta">
                                {place.category && <span className="d4-card-category">{place.category}</span>}
                                {(place.area || allCities) && <span>{place.area || place.city}</span>}
                              </span>
                            </span>
                          </button>
                          <MutationButton type="button" className="d4-card-check" onClick={() => toggle(place.id)}
                            aria-label={`${isSelected ? "Unchoose" : "Choose"} ${place.name}`} aria-pressed={isSelected}>
                            {isSelected ? <Check size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
                          </MutationButton>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {!loading && !error && !!cityPlacesList.length && !places.length && (
                  <div className="d4-empty-filter">
                    <p>No places match these filters.</p>
                    <button type="button" onClick={clearFilters}>Clear filters</button>
                  </div>
                )}
              </div>

              {focused && (editing && renderEdit ? renderEdit(focused, () => setEditing(false)) : <PlaceDetails
                key={focused.id} embedded place={{ ...focused, selected: selected.has(focused.id) }}
                onClose={closePlace} onToggleTrip={() => toggle(focused.id)}
                onEdit={renderEdit ? () => setEditing(true) : onEdit ? () => onEdit(focused) : undefined}
              />)}
              {focusedId && !focused && !loading && <div className="d4-missing-place">
                <button type="button" aria-label="Back to places" onClick={closePlace}>Back to places</button>
                <p>This place is no longer available.</p>
              </div>}
            </>}
          </div>
        </aside>

        <main className="new-preview d4-map-area" inert={drawer.mapCovered}>
          <DesignMap
            places={trip?.places ?? []}
            selected={selected}
            city={city}
            onCity={planMode ? undefined : changeCity}
            onPlace={planMode ? undefined : place => openPlace(place.id)}
            focusedPlaceId={focusedId}
            workspace={workspace}
            bottomInset={0}
            leftInset={0}
            className="d4-map"
            routeStops={stays}
            cityStatuses={cityStatuses}
            palette="journey"
            showInformation={false}
          />
        </main>
      </div>

      {!planMode && <footer className="d4-stays">
        <details>
          <summary className="d4-route-summary">
            <ChevronDown size={16} aria-hidden="true" />
            Route summary
            {!!stays.length && <small>{stays.length} {stays.length === 1 ? "stay" : "stays"}</small>}
          </summary>
          <div className="d4-route-content">
            <h2><Hotel size={14} aria-hidden="true" /> Accommodation by stay</h2>
            {stays.length ? (
              <ol className="d4-stays-list">
                {stays.map(stay => (
                  <li key={stay.stayId}>
                    <button type="button" onClick={() => changeCity(stay.city)} aria-pressed={city === stay.city}
                      className="d4-stay" data-status={stay.status} title={stay.detail}
                      aria-label={`${stay.city}, ${stayDate(stay.checkIn)} to ${stayDate(stay.checkOut)}, accommodation ${stay.label.toLowerCase()}, ${stay.detail}`}>
                      <strong>{stay.city}</strong>
                      <small>{stayDate(stay.checkIn)} to {stayDate(stay.checkOut)}</small>
                      <small className="d4-stay-status">{stay.label}</small>
                    </button>
                  </li>
                ))}
              </ol>
            ) : <p>No city stays planned yet.</p>}
            <TransportBookings trip={trip} />
          </div>
        </details>
      </footer>}
    </div>
  );
}
