import { useCallback, useMemo, useState } from "react";
import { defaultPlanDate, useTripToday } from "./plan/current-day";
import { datesForTrip, daySummary } from "./plan/planning";
import { dayStops, routeVisits, type DayStop, type RouteVisit } from "./plan/route";
import type { TripSnapshot } from "./types";

type Level = "trip" | "city" | "day";

export type TripWorkspace = {
  planning: boolean;
  level: Level;
  visits: RouteVisit[];
  stops: DayStop[];
  date: string;
  city: string;
  visitId: string | null;
  activeId: string | null;
  showSaved: boolean;
  fitKey: number;
  revealKey: number;
  setLevel: (level: Level, fit?: boolean) => void;
  setShowSaved: (value: boolean) => void;
  selectVisit: (id: string) => void;
  selectStop: (id: string) => void;
  selectPlace: (id: string) => void;
  placeId: string | null;
  clearPlace: () => void;
  selectDate: (date: string) => void;
};

function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function includesDate(visit: RouteVisit, date: string) {
  return !!date && visit.checkIn <= date && date < visit.checkOut;
}

export function useTripWorkspace(snapshot: TripSnapshot, planning: boolean, openPlan: () => void): TripWorkspace {
  const { id: tripId, timeZone, startDate, endDate } = snapshot.trip;
  const today = useTripToday(timeZone);
  const dates = useMemo(() => datesForTrip(snapshot), [snapshot]);
  const preferredDate = useMemo(() => defaultPlanDate(snapshot, today), [snapshot, today]);
  const visits = useMemo(() => routeVisits(snapshot), [snapshot]);
  const datedVisits = useMemo(
    () => visits.filter(({ checkIn, checkOut }) =>
      checkIn < checkOut && isCalendarDate(checkIn) && isCalendarDate(checkOut),
    ),
    [visits],
  );
  const [showSaved, setShowSaved] = useState(true);
  const [state, setState] = useState(() => ({
    tripId,
    today,
    date: preferredDate,
    explicitVisitId: null as string | null,
    activeId: null as string | null,
    placeId: null as string | null,
    level: (planning ? "day" : "city") as Level,
    fitKey: 0,
    revealKey: 0,
  }));
  const reset = state.tripId !== tripId || state.today !== today;
  let date = state.date;
  if (reset || !date || dates.length === 0) date = preferredDate;
  else if (date < startDate) date = startDate;
  else if (date > endDate) date = endDate;

  const stops = useMemo(() => date ? dayStops(snapshot, date) : [], [snapshot, date]);
  const summaryCity = useMemo(() => date ? daySummary(snapshot, date).cities[0] : undefined, [snapshot, date]);
  const visitsOnDate = datedVisits.filter((visit) => includesDate(visit, date));
  const explicitVisit = reset ? undefined : visitsOnDate.find((visit) => visit.id === state.explicitVisitId);
  const visit = explicitVisit ?? visitsOnDate[0];
  const explicitVisitId = explicitVisit?.id ?? null;
  const keepFocus = !reset && date === state.date;
  const activeId = keepFocus && stops.some((stop) => stop.id === state.activeId) ? state.activeId : null;
  const placeId = keepFocus && snapshot.places.some((place) => place.id === state.placeId) ? state.placeId : null;

  if (reset || date !== state.date || explicitVisitId !== state.explicitVisitId
    || activeId !== state.activeId || placeId !== state.placeId) {
    setState({ ...state, tripId, today, date, explicitVisitId, activeId, placeId });
  }

  const setLevel = useCallback((level: Level, fit = false) => {
    setState((current) => !fit && current.level === level
      ? current
      : { ...current, level, fitKey: current.fitKey + Number(fit) });
  }, []);

  const selectVisit = useCallback((id: string) => {
    const visit = datedVisits.find((candidate) => candidate.id === id);
    if (!visit) return;
    const firstDate = dates.find((day) => includesDate(visit, day));
    if (!firstDate) return;
    setState((current) => ({
      ...current,
      date: includesDate(visit, current.date) ? current.date : firstDate,
      explicitVisitId: id,
      level: "city",
      activeId: null,
      placeId: null,
      fitKey: current.fitKey + 1,
      revealKey: current.revealKey + 1,
    }));
    if (!planning) openPlan();
  }, [datedVisits, dates, planning, openPlan]);

  const selectDate = useCallback((date: string) => {
    if (!dates.includes(date)) return;
    setState((current) => ({
      ...current,
      date,
      level: "day",
      activeId: null,
      placeId: null,
      fitKey: current.fitKey + 1,
      revealKey: current.revealKey + 1,
    }));
  }, [dates]);

  const selectStop = useCallback((id: string) => {
    if (!stops.some((stop) => stop.id === id)) return;
    setState((current) => current.date === date ? {
      ...current,
      activeId: id,
      placeId: null,
      level: "day",
      revealKey: current.revealKey + 1,
    } : current);
    if (!planning) openPlan();
  }, [date, stops, planning, openPlan]);

  const selectPlace = useCallback((id: string) => {
    if (!snapshot.places.some((place) => place.id === id)) return;
    setState((current) => ({ ...current, placeId: id, revealKey: current.revealKey + 1 }));
  }, [snapshot.places]);

  const clearPlace = useCallback(() => {
    setState((current) => current.placeId === null ? current : { ...current, placeId: null });
  }, []);

  return {
    planning,
    level: state.level,
    visits,
    stops,
    date,
    city: visit?.name || summaryCity || visits[0]?.name || snapshot.places[0]?.city || "All cities",
    visitId: visit?.id ?? null,
    activeId,
    showSaved,
    fitKey: state.fitKey,
    revealKey: state.revealKey,
    setLevel,
    setShowSaved,
    selectVisit,
    selectStop,
    selectPlace,
    placeId,
    clearPlace,
    selectDate,
  };
}
