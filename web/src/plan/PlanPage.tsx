import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CalendarDays, Clock3, ExternalLink, Hotel, Plus, Ticket, TrainFront, X } from "lucide-react";
import { formatDateTime, longDate, shortDate, weekday } from "../format";
import type { TripWorkspace } from "../trip-workspace";
import type { Activity, Booking, Place, TravelLeg, TripSnapshot } from "../types";
import { MutationButton } from "../trip-editing";
import { useTripToday } from "./current-day";
import { daySummary, datesForTrip, isCheckoutDay } from "./planning";
import { directionsUrl, journeyMode, moveDayStop } from "./route";
import BookingEditor from "./BookingEditor";
import BookingsPanel from "./BookingsPanel";
import JourneysPanel from "./JourneysPanel";
import PlaceDetails from "./PlaceDetails";
import RoutePanel, { dateLabel } from "./RoutePanel";
import StayEditor from "./StayEditor";
import TravelEditor from "./TravelEditor";
import TripCalendar from "./TripCalendar";
import "./plan.css";

export type PlanPageProps = {
  snapshot: TripSnapshot;
  workspace: TripWorkspace;
  update: (fn: (s: TripSnapshot) => TripSnapshot) => boolean;
};

const hoursLabel = (minutes:number) => `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`;

const durationLabel = (minutes: number | null | undefined) =>
  minutes == null || minutes <= 0 ? "Time unknown" : `${minutes} min`;

const formatBookingSource = (source: string, timeZone?: string | null) => {
  if (!source) return "Date unknown";
  if (/^\d{4}-\d{2}-\d{2}$/.test(source)) {
    return shortDate(source);
  }
  const instant = Date.parse(source);
  if (!Number.isFinite(instant)) return source;
  return formatDateTime(source, timeZone || "Asia/Tokyo");
};

const bookingWhen = (booking: Booking, timeZone?: string | null) => {
  if (booking.checkIn) {
    return `Check-in ${formatBookingSource(booking.checkIn, timeZone)}${booking.checkOut ? ` · check-out ${formatBookingSource(booking.checkOut, timeZone)}` : ""}`;
  }
  if (booking.start && booking.end) {
    return `${formatBookingSource(booking.start, timeZone)} – ${formatBookingSource(booking.end, timeZone)}`;
  }
  const source = booking.start || booking.date;
  return source ? formatBookingSource(source, timeZone) : "Date unknown";
};

export function Commitment({ booking, date, timeZone, onEdit }: { booking: Booking; date: string; timeZone?: string | null; onEdit:()=>void }) {
  const checkoutToday = isCheckoutDay(booking, date, timeZone);
  return (
    <div className={`plan-commitment plan-booking-${booking.kind}`}>
      <span className="plan-commitment-icon" aria-hidden="true">
        {booking.kind === "hotel" ? <Hotel size={15} /> : <Ticket size={15} />}
      </span>
      <span className="plan-commitment-copy">
        <button type="button" className="plan-booking-link" onClick={onEdit}>{booking.title}</button>
        <small>
          {checkoutToday ? "Checking out today" : booking.kind === "hotel" ? "Accommodation" : booking.kind || "Booking"}
          {booking.location ? ` · ${booking.location}` : ""}
          {booking.status ? ` · ${booking.status}` : ""}
          {` · ${bookingWhen(booking, timeZone)}`}
        </small>
      </span>
    </div>
  );
}

function SavedPlacePicker({ id, places, city, scheduledIds, onAdd, onDetails, onClose }: {
  id: string;
  places: Place[];
  city: string;
  scheduledIds: Set<string | null | undefined>;
  onAdd: (place: Place) => void;
  onDetails: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const candidates = places.filter(place => {
    if (scheduledIds.has(place.id)) return false;
    const searchText = [place.name, place.city, place.area, place.category].filter(Boolean).join(" ").toLocaleLowerCase();
    return terms.every(term => searchText.includes(term));
  }).sort((a, b) => Number(b.city === city) - Number(a.city === city) || a.name.localeCompare(b.name));

  return (
    <section className="plan-picker" id={id} aria-label="Saved places">
      <div className="plan-picker-search">
        <input type="search" aria-label="Search saved places" placeholder="Search saved places" value={query}
          onChange={event => setQuery(event.target.value)} />
        <button type="button" className="plan-control" onClick={onClose} aria-label="Close saved places">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      {candidates.length ? (
        <ul className="plan-picker-list" role="list">
          {candidates.map(place => (
            <li key={place.id}>
              <button type="button" className="plan-picker-place" onClick={() => onDetails(place.id)}>
                <strong>{place.name}</strong>
                {place.city && <small>{[place.city, place.area].filter(Boolean).join(", ")}</small>}
              </button>
              <MutationButton type="button" className="plan-control" onClick={() => onAdd(place)}
                aria-label={`Add ${place.name} to this day`} title="Add to this day">
                <Plus size={16} aria-hidden="true" />
              </MutationButton>
            </li>
          ))}
        </ul>
      ) : <p className="plan-empty">{terms.length ? "No matching saved places." : "No saved places to add to this day."}</p>}
    </section>
  );
}

function CalendarDialog({ snapshot, date, onClose, onSelect }: {
  snapshot: TripSnapshot;
  date: string;
  onClose: () => void;
  onSelect: (date: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="plan-calendar-dialog" aria-label="Whole trip calendar" onCancel={onClose}>
      <div className="plan-calendar-content">
        <button type="button" className="plan-control plan-calendar-close" onClick={onClose} aria-label="Close calendar">
          <X size={16} aria-hidden="true" />
        </button>
        <TripCalendar snapshot={snapshot} selectedDate={date} onSelect={onSelect} />
      </div>
    </dialog>
  );
}

export default function PlanPage({ snapshot, workspace, update }: PlanPageProps) {
  const { date, level, city, visits, visitId, placeId, selectVisit, selectDate, setLevel } = workspace;
  const dates = useMemo(() => datesForTrip(snapshot), [snapshot]);
  const today = useTripToday(snapshot.trip.timeZone);
  const summary = useMemo(() => daySummary(snapshot, date), [date, snapshot]);
  const currentStays = snapshot.stays.filter(stay => date >= stay.checkIn && date < stay.checkOut);
  const scheduledIds = new Set(summary.activities.map(activity => activity.placeId));
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [journeysOpen, setJourneysOpen] = useState(false);
  const [travelDraft, setTravelDraft] = useState<{ leg: TravelLeg; isNew: boolean } | null>(null);
  const [detailPlaceId, setDetailPlaceId] = useState<string | null>(null);
  const [bookingsOpen, setBookingsOpen] = useState(false);
  const [bookingDraft, setBookingDraft] = useState<{ booking: Booking; isNew: boolean } | null>(null);
  const [stayEditor, setStayEditor] = useState<{ id?: string } | null>(null);
  const pickerId = useId();
  const pickerToggle = useRef<HTMLButtonElement>(null);
  const dayStrip = useRef<HTMLDivElement>(null);
  const currentDay = useRef<HTMLButtonElement>(null);
  const detailPlace = snapshot.places.find(place => place.id === (placeId ?? detailPlaceId));

  useEffect(() => {
    const strip = dayStrip.current;
    const button = currentDay.current;
    if (!strip || !button) return;
    const stripBounds = strip.getBoundingClientRect();
    const dayBounds = button.getBoundingClientRect();
    if (dayBounds.left < stripBounds.left || dayBounds.right > stripBounds.right) {
      strip.scrollLeft += dayBounds.left - stripBounds.left - (strip.clientWidth - button.clientWidth) / 2;
    }
  }, [date]);

  function addToDay(place: Place) {
    if (!date || scheduledIds.has(place.id)) return false;
    // Keep the ID stable when the queued mutation replays against a saved snapshot.
    const id = crypto.randomUUID();
    return update(current => {
      if (daySummary(current, date).activities.some(activity => activity.placeId === place.id)) return current;
      return {
        ...current,
        places: current.places.map(item => item.id === place.id ? { ...item, selected: true } : item),
        activities: [...current.activities, {
          id, placeId: place.id, date, startTime: null,
          durationMinutes: place.durationMinutes ?? null, status: "planned",
        }],
      };
    });
  }

  function closePicker() {
    setPickerOpen(false);
    pickerToggle.current?.focus();
  }

  function openVisit(id: string) {
    const visit = visits.find(item => item.id === id);
    if (!visit) return;
    if (dates.some(day => day >= visit.checkIn && day < visit.checkOut)) selectVisit(id);
    else setStayEditor({ id });
  }

  function closeDetails() {
    setDetailPlaceId(null);
    if (placeId) workspace.clearPlace();
  }

  function addBooking(day?: string, location?: string) {
    const end = day ? new Date(day + "T12:00:00Z") : null;
    if (end) end.setUTCDate(end.getUTCDate() + 1);
    setBookingDraft({
      isNew: true,
      booking: {
        id: crypto.randomUUID(), title: "", kind: day ? "hotel" : "ticket", status: "planned",
        location: location || null, checkIn: day || null, checkOut: end?.toISOString().slice(0, 10) || null,
      },
    });
  }

  function openJourney(leg?: TravelLeg) {
    if (leg) setTravelDraft({ leg, isNew: false });
    else setJourneysOpen(true);
  }

  return (
    <section className="plan-page" aria-label="Plan">
      <div className="plan-navigation">
        <div className="plan-toolbar">
          <button type="button" className="plan-control" aria-pressed={level === "trip"} onClick={() => setLevel("trip", true)}>
            Trip
          </button>
          <select className="plan-visit-select" aria-label="City visit"
            value={level === "trip" ? "" : visitId ?? ""}
            onChange={event => openVisit(event.target.value)}>
            <option value="" disabled>{level === "trip" ? "Choose a city visit" : city || "No city stay"}</option>
            {visits.map(visit => (
              <option value={visit.id} key={visit.id}>
                {visit.name}, {dateLabel(visit.checkIn)} to {dateLabel(visit.checkOut)}
              </option>
            ))}
          </select>
          <button type="button" className="plan-control" onClick={() => setCalendarOpen(true)}
            aria-label="Whole trip" title="Whole trip calendar">
            <CalendarDays size={17} aria-hidden="true" />
          </button>
        </div>
        {dates.length > 0 && (
          <div className="plan-date-nav">
            <div className="plan-date-list" ref={dayStrip} role="group" aria-label="Trip dates">
              {dates.map(day => (
                <button type="button" key={day} ref={day === date ? currentDay : undefined}
                  className="plan-date" aria-label={shortDate(day)} title={longDate(day)}
                  aria-current={day === date && level !== "trip" ? "date" : undefined}
                  onClick={() => selectDate(day)}>
                  <span>{weekday(day)}</span><strong>{shortDate(day)}</strong>
                </button>
              ))}
            </div>
            <button type="button" className="plan-control" disabled={!dates.includes(today)} onClick={() => selectDate(today)}>
              Today
            </button>
          </div>
        )}
      </div>

      {level !== "trip" && (
        <header className="plan-day-heading">
          <div className="plan-day-title">
            <h1>{date ? longDate(date) : "Choose a day"}</h1>
            {date && <p className={summary.knownMinutes > 720 ? "plan-capacity is-over" : "plan-capacity"}>
              {summary.knownMinutes > 720
                ? `${summary.knownMinutes - 720} min over the 09:00 to 21:00 window`
                : `Up to ${hoursLabel(summary.remainingMinutes)} free between 09:00 and 21:00`}
            </p>}
          </div>
          <button type="button" className="plan-control" ref={pickerToggle} disabled={!date} aria-expanded={pickerOpen} aria-controls={pickerOpen ? pickerId : undefined}
            onClick={() => setPickerOpen(open => !open)}>
            <Plus size={15} aria-hidden="true" /> Add stop
          </button>
        </header>
      )}
      {level !== "trip" && date && pickerOpen && (
        <SavedPlacePicker id={pickerId} places={snapshot.places} city={city} scheduledIds={scheduledIds}
          onAdd={place => { if (addToDay(place)) closePicker(); }}
          onDetails={setDetailPlaceId} onClose={closePicker} />
      )}
      <RoutePanel snapshot={snapshot} workspace={workspace} onVisit={openVisit} onStays={id => setStayEditor({ id })}
        onJourney={openJourney} onDetails={place => setDetailPlaceId(place.id)}
        onMove={(id, direction) => update(current => moveDayStop(current, date, id, direction))}
        onRemove={id => update(current => ({ ...current, activities: current.activities.filter(activity => activity.id !== id) }))}
        onUpdate={(id, patch) => update(current => ({
          ...current, activities: current.activities.map(activity => activity.id === id ? { ...activity, ...patch } : activity),
        }))} />

      {level !== "trip" && <>
        {summary.overlaps && <p className="plan-conflict" role="status">Overlapping: {summary.conflicts.join(", ")}</p>}
        {date && <details className="plan-time-details">
          <summary><Clock3 size={14} aria-hidden="true" /> Time estimate{summary.unknownDurations ? `, ${summary.unknownDurations} durations unknown` : ""}</summary>
          <p>Meals and unrecorded local travel still need time in the 09:00 to 21:00 planning window.</p>
          {summary.calculationNotes.map((note, index) => <p key={index}>{note}</p>)}
        </details>}
        <section className="plan-commitments" aria-label="Commitments">
          <div className="plan-section-head">
            <h2>Commitments</h2>
            <div className="plan-commitment-tools">
              <button type="button" className="plan-booking-link" onClick={() => setJourneysOpen(true)}>Journeys</button>
              <button type="button" className="plan-booking-link" onClick={() => setBookingsOpen(true)}>Bookings</button>
            </div>
          </div>
          {currentStays.map(stay => (
            <div className="plan-commitment plan-stay-commitment" key={stay.id}>
              <span className="plan-commitment-icon"><Hotel size={15} aria-hidden="true" /></span>
              <span className="plan-commitment-copy">
                <button type="button" className="plan-booking-link" title={stay.name || stay.city}
                  onClick={() => setStayEditor({ id: stay.id })}>{stay.name || `Stay in ${stay.city}`}</button>
              </span>
            </div>
          ))}
          {summary.travelLegs.map(leg => {
            const mode = journeyMode(leg.mode);
            return (
              <div className="plan-commitment" key={leg.id}>
                <span className="plan-commitment-icon"><TrainFront size={15} aria-hidden="true" /></span>
                <span className="plan-commitment-copy">
                  <button type="button" className="plan-booking-link" onClick={() => openJourney(leg)}>{leg.from} to {leg.to}</button>
                  <small>{leg.mode || "Travel"}, {durationLabel(leg.durationMinutes)}{leg.estimated ? ", estimated" : ""}</small>
                </span>
                {(mode || !leg.mode?.trim()) && leg.from.trim() && leg.to.trim() && (
                  <a className="route-panel-link" href={directionsUrl(leg.from, leg.to, mode)}
                    target="_blank" rel="noreferrer" aria-label={`Open directions from ${leg.from} to ${leg.to} in Google Maps`}>
                    Google Maps <ExternalLink size={12} aria-hidden="true" />
                  </a>
                )}
              </div>
            );
          })}
          {summary.bookings.map(booking => (
            <Commitment key={booking.id} booking={booking} date={date} timeZone={snapshot.trip.timeZone}
              onEdit={() => setBookingDraft({ booking, isNew: false })} />
          ))}
          {(summary.accommodationCovered || (date >= (snapshot.trip.arrival?.date || snapshot.trip.startDate)
            && date < (snapshot.trip.departure?.date || snapshot.trip.endDate))) && (
            <div className="plan-lodging-status">
              <span>{summary.accommodationCovered ? "Confirmed accommodation" : `No confirmed accommodation for ${shortDate(date)}`}</span>
              {!summary.accommodationCovered && <MutationButton type="button" className="plan-control"
                onClick={() => addBooking(date, currentStays[0]?.city || summary.cities[0])}>Add accommodation</MutationButton>}
            </div>
          )}
          {!currentStays.length && !summary.travelLegs.length && !summary.bookings.length && (
            <p className="plan-empty">No commitments for this day.</p>
          )}
        </section>
      </>}

      {calendarOpen && <CalendarDialog snapshot={snapshot} date={date} onClose={() => setCalendarOpen(false)}
        onSelect={next => { selectDate(next); setCalendarOpen(false); }} />}
      {stayEditor && <StayEditor snapshot={snapshot} initialId={stayEditor.id} onClose={() => setStayEditor(null)}
        onSave={stays => { if (update(current => ({ ...current, stays }))) setStayEditor(null); }} />}
      {bookingsOpen && <BookingsPanel snapshot={snapshot} onClose={() => setBookingsOpen(false)}
        onEdit={booking => setBookingDraft({ booking, isNew: false })} onAdd={addBooking} />}
      {bookingDraft && <BookingEditor initial={bookingDraft.booking} isNew={bookingDraft.isNew} timeZone={snapshot.trip.timeZone}
        onClose={() => setBookingDraft(null)} onSave={booking => {
          if (update(current => ({
            ...current, bookings: bookingDraft.isNew
              ? [...current.bookings, booking]
              : current.bookings.map(item => item.id === booking.id ? booking : item),
          }))) setBookingDraft(null);
        }} />}
      {journeysOpen && <JourneysPanel legs={snapshot.travelLegs} onClose={() => setJourneysOpen(false)} onEdit={openJourney}
        onAdd={() => setTravelDraft({
          isNew: true, leg: { id: crypto.randomUUID(), date, from: summary.cities[0] || "", to: "", mode: "train", durationMinutes: null, estimated: true },
        })} />}
      {travelDraft && <TravelEditor initial={travelDraft.leg} isNew={travelDraft.isNew} onClose={() => setTravelDraft(null)}
        onSave={leg => {
          if (update(current => ({
            ...current, travelLegs: travelDraft.isNew
              ? [...current.travelLegs, leg]
              : current.travelLegs.map(item => item.id === leg.id ? leg : item),
          }))) setTravelDraft(null);
        }}
        onRemove={travelDraft.isNew ? undefined : () => {
          if (update(current => ({
            ...current, travelLegs: current.travelLegs.filter(leg => leg.id !== travelDraft.leg.id),
          }))) setTravelDraft(null);
        }} />}
      {detailPlace && <PlaceDetails key={detailPlace.id} place={detailPlace} scheduled={scheduledIds.has(detailPlace.id)}
        onClose={closeDetails} onAdd={date ? () => {
          if (addToDay(detailPlace)) {
            closeDetails();
            closePicker();
            if (level === "trip") selectDate(date);
          }
        } : undefined} />}
    </section>
  );
}
