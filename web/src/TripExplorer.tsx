import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { PlacesExplorer } from "./places/PlacesExplorer";
import { displayPlaces } from "./places/displayPlaces";
import { AddPlaceModal, EditPlaceModal } from "./places/PlaceModals";
import PlanPage from "./plan/PlanPage";
import { useTripWorkspace } from "./trip-workspace";
import type { TripSnapshot } from "./types";
import type { TripMutate } from "./trip-store";

// Keep the drawer and MapLibre instance mounted when only the active tab changes.
export function TripExplorer({ snapshot, update, header, planning }: {
  snapshot: TripSnapshot;
  update: TripMutate;
  header: ReactNode;
  planning: boolean;
}) {
  const navigate = useNavigate();
  const openPlan = useCallback(() => {
    void navigate({ to: "/plan", resetScroll: false });
  }, [navigate]);
  const displayTrip = useMemo(() => ({ ...snapshot, places: displayPlaces(snapshot.places) }), [snapshot]);
  const workspace = useTripWorkspace(displayTrip, planning, openPlan);
  const [adding, setAdding] = useState(false);
  const selected = useMemo(
    () => new Set(snapshot.places.filter(place => place.selected).map(place => place.id)),
    [snapshot.places],
  );

  const togglePlace = (id: string) => update(current => ({
    ...current,
    places: current.places.map(place => place.id === id ? { ...place, selected: !place.selected } : place),
  }));

  return <>
    <PlacesExplorer
      workspace={workspace}
      planPanel={planning ? <PlanPage snapshot={displayTrip} update={update} workspace={workspace}/> : undefined}
      trip={displayTrip} selected={selected} toggle={togglePlace}
      loading={false} error="" header={header} onAdd={() => setAdding(true)}
      renderEdit={(place, close) => <EditPlaceModal key={place.id} embedded
        place={snapshot.places.find(p => p.id === place.id) ?? place}
        onClose={close} onSave={updated => {
          if (!update(current => ({
            ...current,
            places: current.places.map(item => item.id === updated.id ? updated : item),
          }))) return false;
          close();
          return true;
        }}/>}/>
    {adding && <AddPlaceModal onClose={() => setAdding(false)} onAdd={place => {
      if (!update(current => ({ ...current, places: [...current.places, place] }))) return false;
      setAdding(false);
      return true;
    }}/>}
  </>;
}
