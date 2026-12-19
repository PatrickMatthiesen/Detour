import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CalendarDays,
  ChevronRight,
  ExternalLink,
  Plus,
  Trash2,
} from "lucide-react";
import type { Place, TravelLeg, TripSnapshot } from "../types";
import { MutationButton, useTripEditing } from "../trip-editing";
import { daySummary } from "./planning";
import RouteMap from "./RouteMap";
import {
  canMoveStop,
  dayStops,
  directionsUrl,
  journeyMode,
  placeEndpoint,
  routeVisits,
  type RouteVisit,
} from "./route";
import "./RoutePanel.css";

type RoutePanelProps = {
  snapshot: TripSnapshot;
  date: string;
  dates: string[];
  onDate: (date: string) => void;
  onClose: () => void;
  onAdd: (place: Place) => boolean;
  onRemove: (id: string) => void;
  onMove: (id: string, direction: -1 | 1) => void;
  onStays: (id?: string) => void;
  onJourney: (leg?: TravelLeg) => void;
};

const shortDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", day: "numeric", month: "short",
});
const longDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", weekday: "long", day: "numeric", month: "long",
});

function dateLabel(date: string, format = shortDate) {
  const parsed = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date || "Date unknown" : format.format(parsed);
}

function durationLabel(minutes?: number | null) {
  return minutes != null && Number.isFinite(minutes) && minutes >= 0 ? `${minutes} min` : "";
}

function MapsLink({ from, to, mode, fromName = from, toName = to, children }: {
  from: string | null;
  to: string;
  mode: Parameters<typeof directionsUrl>[2];
  fromName?: string | null;
  toName?: string;
  children: string;
}) {
  const directions = mode ? `${mode} directions` : "directions";
  return (
    <a
      className="route-panel-link"
      href={directionsUrl(from, to, mode)}
      target="_blank"
      rel="noreferrer"
      aria-label={`${children}, ${directions} from ${fromName || "your location"} to ${toName} (opens in Google Maps in a new tab)`}
    >
      {children}<ExternalLink aria-hidden="true" size={12} />
    </a>
  );
}

function journeyDetails(leg: TravelLeg) {
  return [dateLabel(leg.date), leg.mode, durationLabel(leg.durationMinutes), leg.estimated ? "estimated" : ""]
    .filter(Boolean)
    .join(" · ");
}

function TripRoute({ snapshot, onVisit, onStays, onJourney }: {
  snapshot: TripSnapshot;
  onVisit: (visit: RouteVisit) => void;
  onStays: RoutePanelProps["onStays"];
  onJourney: RoutePanelProps["onJourney"];
}) {
  const { canEdit } = useTripEditing();
  const visits = useMemo(() => routeVisits(snapshot), [snapshot]);
  const matchedIds = new Set(visits.slice(0, -1).map(visit => visit.leg?.id));
  const unmatched = snapshot.travelLegs.filter(leg => !matchedIds.has(leg.id))
    .sort((a, b) => a.date.localeCompare(b.date));
  const headingId = useId();
  const selectVisit = (id: string) => {
    const visit = visits.find(visit => visit.id === id);
    if (visit) onVisit(visit);
  };

  return (
    <div className="route-panel-layout">
      <div className="route-panel-map">
        <RouteMap points={visits} activeId={null} onSelect={selectVisit} scope="trip" />
      </div>
      <section className="route-panel-list" aria-labelledby={headingId}>
        <div className="route-panel-list-heading">
          <h2 id={headingId}>City visits</h2>
          <div className="route-panel-actions">
            <button type="button" className="route-panel-link" onClick={() => onStays()}>
              {canEdit ? "Edit stays" : "View stays"}
            </button>
            <button type="button" className="route-panel-link" onClick={() => onJourney()}>Journeys</button>
          </div>
        </div>
        {visits.length ? (
          <ol className="route-panel-order" role="list">
            {visits.map((visit, index) => {
              const next = visits[index + 1];
              const { leg } = visit;
              const mode = journeyMode(leg?.mode);
              return (
                <li key={visit.id}>
                  <button type="button" className="route-panel-item route-panel-visit" onClick={() => onVisit(visit)}>
                    <span className="route-panel-number" aria-hidden="true">{index + 1}</span>
                    <span className="route-panel-item-copy">
                      <strong>{visit.name}</strong>
                      <span className="route-panel-meta">
                        <time dateTime={visit.checkIn}>{dateLabel(visit.checkIn)}</time>
                        {" to "}
                        <time dateTime={visit.checkOut}>{dateLabel(visit.checkOut)}</time>
                        {" · "}{visit.accommodation}
                        {!visit.coordinates && <span className="route-panel-unlocated"> · City location missing</span>}
                      </span>
                    </span>
                    <ChevronRight className="route-panel-chevron" aria-hidden="true" size={16} />
                  </button>
                  {next && next.name !== visit.name && (
                    <div className="route-panel-connection">
                      {leg ? (
                        <button
                          type="button"
                          className="route-panel-link"
                          onClick={() => onJourney(leg)}
                          aria-label={`${canEdit ? "Edit" : "View"} journey from ${visit.name} to ${next.name}, ${journeyDetails(leg)}`}
                        >
                          {journeyDetails(leg)}
                        </button>
                      ) : <span className="route-panel-meta">No direct journey matched</span>}
                      {(mode || !leg?.mode?.trim()) && visit.name.trim() && next.name.trim() && (
                        <MapsLink from={visit.name} to={next.name} mode={mode}>
                          Google Maps
                        </MapsLink>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        ) : <p className="route-panel-empty">Add a city stay to start the trip route.</p>}
        {unmatched.length > 0 && (
          <div className="route-panel-unmatched">
            <h3>Journeys without a matching connection</h3>
            <ul className="route-panel-order" role="list">
              {unmatched.map(leg => {
                const mode = journeyMode(leg.mode);
                return (
                  <li className="route-panel-unmatched-item" key={leg.id}>
                    <div className="route-panel-item-copy">
                      <button type="button" className="route-panel-link" onClick={() => onJourney(leg)}>
                        {leg.from || "Unknown origin"} to {leg.to || "Unknown destination"}
                      </button>
                      <span className="route-panel-meta">{journeyDetails(leg)}</span>
                    </div>
                    {(mode || !leg.mode?.trim()) && leg.from.trim() && leg.to.trim() && (
                      <MapsLink from={leg.from} to={leg.to} mode={mode}>
                        Google Maps
                      </MapsLink>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}

function DayRoute({ snapshot, date, cities, onAdd, onMove, onRemove }: Pick<
  RoutePanelProps, "snapshot" | "date" | "onAdd" | "onMove" | "onRemove"
> & { cities: string[] }) {
  const { canEdit, reason } = useTripEditing();
  const stops = useMemo(() => dayStops(snapshot, date), [snapshot, date]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [placeId, setPlaceId] = useState("");
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const headingId = useId();
  const activeId = stops.some(stop => stop.id === selectedId) ? selectedId : null;
  const scheduledIds = new Set(stops.map(stop => stop.activity.placeId));
  const unscheduled = snapshot.places.filter(place => !scheduledIds.has(place.id))
    .sort((a, b) => Number(cities.includes(b.city)) - Number(cities.includes(a.city))
      || a.city.localeCompare(b.city) || a.name.localeCompare(b.name));
  const placeToAdd = unscheduled.find(place => place.id === placeId);
  const endpoints = stops.map(stop => stop.place ? placeEndpoint(stop.place) : null);

  function selectPin(id: string) {
    setSelectedId(id);
    const button = rowButtons.current.get(id);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  return (
    <div className="route-panel-layout">
      <div className="route-panel-map">
        <RouteMap points={stops} activeId={activeId} onSelect={selectPin} scope="day" />
      </div>
      <section className="route-panel-list" aria-labelledby={headingId}>
        <div className="route-panel-list-heading">
          <h2 id={headingId}>Planned stops</h2>
          {stops.some(stop => stop.activity.startTime?.trim()) && (
            <span className="route-panel-meta">Use the arrows on untimed stops to move them before or after timed stops.</span>
          )}
        </div>
        {stops.length ? (
          <ol className="route-panel-order" role="list">
            {stops.map((stop, index) => {
              const { activity, place } = stop;
              const from = endpoints[index - 1] || null;
              const to = endpoints[index];
              const fromName = from ? stops[index - 1].name : null;
              const meta = [
                place?.city,
                activity.startTime?.trim(),
                durationLabel(activity.durationMinutes ?? place?.durationMinutes),
                !stop.coordinates ? "Location missing on map" : "",
              ].filter(Boolean).join(" · ");
              return (
                <li className={activeId === stop.id ? "route-panel-stop is-active" : "route-panel-stop"} key={stop.id}>
                  <button
                    type="button"
                    className="route-panel-item"
                    ref={node => {
                      if (node) rowButtons.current.set(stop.id, node);
                      else rowButtons.current.delete(stop.id);
                    }}
                    onClick={() => setSelectedId(stop.id)}
                    aria-pressed={activeId === stop.id}
                  >
                    <span className="route-panel-number" aria-hidden="true">{index + 1}</span>
                    <span className="route-panel-item-copy">
                      <strong>{stop.name}</strong>
                      {meta && <span className="route-panel-meta">{meta}</span>}
                    </span>
                  </button>
                  <div className="route-panel-stop-tools">
                    <div className="route-panel-directions">
                      {to ? (
                        <>
                          <span>{from ? "Google Maps" : "Google Maps from your location"}</span>
                          <MapsLink from={from} to={to} fromName={fromName} toName={stop.name} mode="walking">Walk</MapsLink>
                          <MapsLink from={from} to={to} fromName={fromName} toName={stop.name} mode="transit">Transit</MapsLink>
                        </>
                      ) : <span>Directions unavailable</span>}
                    </div>
                    <div className="route-panel-stop-buttons">
                      <MutationButton
                        type="button"
                        className="route-panel-icon"
                        disabled={!canMoveStop(activity, stops[index - 1]?.activity)}
                        onClick={() => onMove(activity.id, -1)}
                        aria-label={`Move ${stop.name} up`}
                      ><ArrowUp size={16} aria-hidden="true" /></MutationButton>
                      <MutationButton
                        type="button"
                        className="route-panel-icon"
                        disabled={!canMoveStop(activity, stops[index + 1]?.activity)}
                        onClick={() => onMove(activity.id, 1)}
                        aria-label={`Move ${stop.name} down`}
                      ><ArrowDown size={16} aria-hidden="true" /></MutationButton>
                      <MutationButton
                        type="button"
                        className="route-panel-icon route-panel-remove"
                        onClick={() => onRemove(activity.id)}
                        aria-label={`Remove ${stop.name} from this day`}
                      ><Trash2 size={16} aria-hidden="true" /></MutationButton>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        ) : <p className="route-panel-empty">No stops planned for this day.</p>}
        <div className="route-panel-add">
          {unscheduled.length ? (
            <form onSubmit={event => {
              event.preventDefault();
              if (canEdit && placeToAdd && onAdd(placeToAdd)) setPlaceId("");
            }}>
              <label>
                <span>Add a saved place</span>
                <select
                  value={placeToAdd?.id || ""}
                  disabled={!canEdit}
                  title={canEdit ? undefined : reason}
                  onChange={event => setPlaceId(event.target.value)}
                >
                  <option value="">Choose a place</option>
                  {unscheduled.map(place => (
                    <option key={place.id} value={place.id}>{place.name}{place.city ? ` · ${place.city}` : ""}</option>
                  ))}
                </select>
              </label>
              <MutationButton type="submit" className="route-panel-button" disabled={!placeToAdd}>
                <Plus size={16} aria-hidden="true" /> Add stop
              </MutationButton>
            </form>
          ) : <p className="route-panel-meta">No saved places to add to this day.</p>}
        </div>
      </section>
    </div>
  );
}

export default function RoutePanel(props: RoutePanelProps) {
  const { snapshot, date, dates, onDate, onClose, onStays, onJourney } = props;
  const [scope, setScope] = useState<"trip" | "day">("trip");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const currentDate = date || dates[0] || "";
  const dayOpen = scope === "day" && Boolean(currentDate);
  const dayDates = dates.includes(currentDate) ? dates : [...dates, currentDate].sort();
  const dayCities = useMemo(
    () => dayOpen ? daySummary(snapshot, currentDate).cities : [],
    [snapshot, currentDate, dayOpen],
  );

  useEffect(() => {
    headingRef.current?.focus();
  }, [dayOpen]);

  function openDay(nextDate: string) {
    if (!nextDate) return;
    if (nextDate !== date) onDate(nextDate);
    setScope("day");
  }

  function openVisit(visit: RouteVisit) {
    const checkIn = visit.checkIn.slice(0, 10);
    const checkOut = visit.checkOut.slice(0, 10);
    const firstTripDay = dates.find(day => day >= checkIn && day < checkOut);
    if (!firstTripDay) {
      onStays(visit.id);
      return;
    }
    openDay(currentDate >= checkIn && currentDate < checkOut ? currentDate : firstTripDay);
  }

  return (
    <section className="route-panel" aria-labelledby={headingId}>
      <header className="route-panel-header">
        <button type="button" className="route-panel-link route-panel-back" onClick={onClose}>
          <ArrowLeft size={16} aria-hidden="true" /> Back to Plan
        </button>
        <div className="route-panel-title-row">
          <div className="route-panel-title">
            <h1 id={headingId} ref={headingRef} tabIndex={-1}>{dayOpen ? dateLabel(currentDate, longDate) : "Trip route"}</h1>
            {dayOpen && dayCities.length > 0 && <p>{dayCities.join(" · ")}</p>}
          </div>
          {dayOpen ? (
            <div className="route-panel-actions">
              <button type="button" className="route-panel-button" onClick={() => setScope("trip")}>
                <ArrowLeft size={16} aria-hidden="true" /> Trip route
              </button>
              <label className="route-panel-date">
                <span>Date</span>
                <select value={currentDate} onChange={event => onDate(event.target.value)}>
                  {dayDates.map(day => <option value={day} key={day}>{dateLabel(day, longDate)}</option>)}
                </select>
              </label>
            </div>
          ) : (
            <button type="button" className="route-panel-button" disabled={!currentDate} onClick={() => openDay(currentDate)}>
              <CalendarDays size={16} aria-hidden="true" /> {currentDate ? `Open ${dateLabel(currentDate)}` : "Open day"}
            </button>
          )}
        </div>
      </header>
      {dayOpen ? (
        <DayRoute
          key={currentDate}
          snapshot={snapshot}
          date={currentDate}
          cities={dayCities}
          onAdd={props.onAdd}
          onMove={props.onMove}
          onRemove={props.onRemove}
        />
      ) : (
        <TripRoute snapshot={snapshot} onStays={onStays} onJourney={onJourney} onVisit={openVisit} />
      )}
    </section>
  );
}
