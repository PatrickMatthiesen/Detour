import { useEffect, useId, useRef, useState, type RefCallback } from "react";
import { ArrowDown, ArrowUp, ChevronRight, ExternalLink, SlidersHorizontal, Trash2 } from "lucide-react";
import type { Activity, Place, TravelLeg, TripSnapshot } from "../types";
import type { TripWorkspace } from "../trip-workspace";
import { MutationButton, MutationInput, useTripEditing } from "../trip-editing";
import { directionsUrl, journeyMode, placeEndpoint, type DayStop, type RouteVisit } from "./route";
import "./RoutePanel.css";

type RoutePanelProps = {
  snapshot: TripSnapshot;
  workspace: TripWorkspace;
  onUpdate: (id: string, patch: Partial<Activity>) => boolean;
  onMove: (id: string, direction: -1 | 1) => void;
  onRemove: (id: string) => void;
  onVisit: (id: string) => void;
  onStays: (id?: string) => void;
  onJourney: (leg?: TravelLeg) => void;
  onDetails: (place: Place) => void;
};

const shortDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", day: "numeric", month: "short",
});

export function dateLabel(date: string) {
  const parsed = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date || "Date unknown" : shortDate.format(parsed);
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

function TripRoute({ snapshot, visits, onVisit, onStays, onJourney }: {
  snapshot: TripSnapshot;
  visits: RouteVisit[];
  onVisit: (id: string) => void;
  onStays: RoutePanelProps["onStays"];
  onJourney: RoutePanelProps["onJourney"];
}) {
  const { canEdit } = useTripEditing();
  const matchedIds = new Set(visits.slice(0, -1).map(visit => visit.leg?.id));
  const unmatched = snapshot.travelLegs.filter(leg => !matchedIds.has(leg.id))
    .sort((a, b) => a.date.localeCompare(b.date));
  const headingId = useId();
  return (
    <section className="route-panel-list" aria-labelledby={headingId}>
      <div className="route-panel-list-heading">
        <h1 id={headingId}>City visits</h1>
        <div className="route-panel-actions">
          <button type="button" className="route-panel-link" onClick={() => onStays()}>
            {canEdit ? "Edit stays" : "View stays"}
          </button>
          <button type="button" className="route-panel-link" onClick={() => onJourney()}>Journeys</button>
        </div>
      </div>
      {visits.length ? (
        <ol className="route-panel-order" aria-label="City visits" role="list">
          {visits.map((visit, index) => {
            const next = visits[index + 1];
            const { leg } = visit;
            const mode = journeyMode(leg?.mode);
            return (
              <li key={visit.id}>
                <button type="button" className="route-panel-item route-panel-visit" onClick={() => onVisit(visit.id)}>
                  <span className="route-panel-number" aria-hidden="true">{index + 1}</span>
                  <span className="route-panel-item-copy">
                    <strong>{visit.name}</strong>{" "}
                    <span className="route-panel-meta">
                      <time dateTime={visit.checkIn}>{dateLabel(visit.checkIn)}</time>
                      {" to "}
                      <time dateTime={visit.checkOut}>{dateLabel(visit.checkOut)}</time>
                      {", "}{visit.accommodation}
                      {!visit.coordinates && <span className="route-panel-unlocated"> City location missing</span>}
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
  );
}

function StopFields({ stop, onUpdate }: { stop: DayStop; onUpdate: RoutePanelProps["onUpdate"] }) {
  const { activity, name } = stop;
  const { canEdit } = useTripEditing();
  const [startTime, setStartTime] = useState(activity.startTime || "");
  const [duration, setDuration] = useState(activity.durationMinutes == null ? "" : String(activity.durationMinutes));

  useEffect(() => {
    setStartTime(activity.startTime || "");
  }, [activity.startTime]);

  useEffect(() => {
    setDuration(activity.durationMinutes == null ? "" : String(activity.durationMinutes));
  }, [activity.durationMinutes]);

  return (
    <div className="route-panel-stop-fields">
      <label className="plan-field">
        <span>Starts</span>
        <MutationInput
          type="time"
          value={startTime}
          onChange={event => setStartTime(event.target.value)}
          onBlur={() => {
            if (!canEdit) return;
            const value = startTime || null;
            if (value !== (activity.startTime || null) && !onUpdate(activity.id, { startTime: value })) {
              setStartTime(activity.startTime || "");
            }
          }}
          aria-label={`Start time for ${name}`}
        />
      </label>
      <label className="plan-field">
        <span>Minutes</span>
        <MutationInput
          type="number"
          min="1"
          inputMode="numeric"
          placeholder={stop.place?.durationMinutes ? String(stop.place.durationMinutes) : "Unknown"}
          value={duration}
          onChange={event => setDuration(event.target.value)}
          onBlur={() => {
            if (!canEdit) return;
            const parsed = Number(duration);
            const value = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
            const saved = activity.durationMinutes ?? null;
            if (value === saved || !onUpdate(activity.id, { durationMinutes: value })) {
              setDuration(saved == null ? "" : String(saved));
            }
          }}
          aria-label={`Duration for ${name}`}
        />
      </label>
    </div>
  );
}

function StopRow({
  stop, previous, next, index, active, register, onSelect, onUpdate, onMove, onRemove, onDetails,
}: Pick<RoutePanelProps, "onUpdate" | "onMove" | "onRemove" | "onDetails"> & {
  stop: DayStop;
  previous?: DayStop;
  next?: DayStop;
  index: number;
  active: boolean;
  register: RefCallback<HTMLLIElement>;
  onSelect: (id: string) => void;
}) {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsId = useId();
  const { activity, place, name } = stop;
  const from = previous?.place ? placeEndpoint(previous.place) || null : null;
  const to = place ? placeEndpoint(place) : "";
  const fromName = from ? previous?.name : null;
  const meta = [
    activity.startTime?.trim(),
    durationLabel(activity.durationMinutes ?? place?.durationMinutes),
    place?.area || place?.city,
  ].filter(Boolean).join(", ");

  return (
    <li className={active ? "route-panel-stop is-active" : "route-panel-stop"} ref={register}>
      <div className="route-panel-stop-header">
        <button type="button" className="route-panel-item" title={name} onClick={() => onSelect(stop.id)} aria-pressed={active}>
          <span className="route-panel-number" aria-hidden="true">{index + 1}</span>
          <span className="route-panel-item-copy">
            <strong>{name}</strong>{" "}
            {meta && <span className="route-panel-meta">{meta}</span>}
          </span>
        </button>
        <button
          type="button"
          className="route-panel-icon"
          onClick={() => setOptionsOpen(open => !open)}
          aria-expanded={optionsOpen}
          aria-controls={optionsId}
          aria-label={`Options for ${name}`}
          title={`Options for ${name}`}
        ><SlidersHorizontal aria-hidden="true" size={16} /></button>
      </div>
      <div className="route-panel-stop-options" id={optionsId} hidden={!optionsOpen}>
        <StopFields stop={stop} onUpdate={onUpdate} />
        <div className="route-panel-stop-tools">
          {to && <>
            <MapsLink from={from} to={to} fromName={fromName} toName={name} mode="walking">Walk</MapsLink>
            <MapsLink from={from} to={to} fromName={fromName} toName={name} mode="transit">Transit</MapsLink>
          </>}
          {place && <button type="button" className="route-panel-link" onClick={() => onDetails(place)}>Details</button>}
        </div>
        <div className="route-panel-stop-tools">
          <MutationButton
            type="button"
            className="route-panel-icon"
            disabled={!previous}
            onClick={() => onMove(activity.id, -1)}
            aria-label={`Move ${name} up`}
            title="Move up in the route. Start times and durations stay the same."
          ><ArrowUp size={16} aria-hidden="true" /></MutationButton>
          <MutationButton
            type="button"
            className="route-panel-icon"
            disabled={!next}
            onClick={() => onMove(activity.id, 1)}
            aria-label={`Move ${name} down`}
            title="Move down in the route. Start times and durations stay the same."
          ><ArrowDown size={16} aria-hidden="true" /></MutationButton>
          <MutationButton
            type="button"
            className="route-panel-icon route-panel-remove"
            onClick={() => onRemove(activity.id)}
            aria-label={`Remove ${name} from this day`}
          ><Trash2 size={16} aria-hidden="true" /></MutationButton>
        </div>
      </div>
    </li>
  );
}

export default function RoutePanel({ snapshot, workspace, onVisit, onStays, onJourney, ...stopActions }: RoutePanelProps) {
  const { activeId, level, revealKey, selectStop, stops, visits, date } = workspace;
  const rows = useRef(new Map<string, HTMLLIElement>());

  useEffect(() => {
    if (level === "trip" || !activeId) return;
    // The drawer can reopen on the same map selection. Scroll once its layout has updated.
    const frame = requestAnimationFrame(() => {
      rows.current.get(activeId)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeId, date, level, revealKey]);

  if (level === "trip") {
    return <TripRoute snapshot={snapshot} visits={visits} onVisit={onVisit} onStays={onStays} onJourney={onJourney} />;
  }

  return stops.length ? (
    <ol className="route-panel-order" aria-label="Planned stops" role="list">
      {stops.map((stop, index) => (
        <StopRow
          key={stop.id}
          stop={stop}
          previous={stops[index - 1]}
          next={stops[index + 1]}
          index={index}
          active={stop.id === activeId}
          register={node => {
            if (node) rows.current.set(stop.id, node);
            else rows.current.delete(stop.id);
          }}
          onSelect={selectStop}
          {...stopActions}
        />
      ))}
    </ol>
  ) : <p className="route-panel-empty">No stops planned for this day.</p>;
}
