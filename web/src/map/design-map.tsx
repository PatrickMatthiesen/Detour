import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import maplibregl from 'maplibre-gl';
import type {Feature,FeatureCollection,LineString,Polygon} from 'geojson';
import type {Place} from '../types';
import {centers, cityMapCenter, unresolvedRouteCities} from '../plan/city-location';
import {STATUS_COLORS, type PlanningStatus, type summarizeCityStops} from '../places/route-status';
import type { TripWorkspace } from '../trip-workspace';
import type { RoutePoint } from '../plan/route';
import { routePosition } from '../plan/route-map-geometry';
import RouteMap, { addRouteLayers, routeSource } from '../plan/RouteMap';
import { browseRouteLevel, levelAfterZoom, workspaceBoundsVisible, workspaceFit } from './workspace-map';
import { locationControl } from './location-control';
import { shortDate } from '../format';
import './design-map.css';
import 'maplibre-gl/dist/maplibre-gl.css';

const defaultAreaRadius=(city:string):[number,number]=>city==='Tokyo'?[.23,.13]:[.10,.08];
/** Return an ellipse perimeter that contains every resolved place in a city. */
export function cityAreaPerimeter(city:string,points:Array<[number,number]>,center=centers[city]):Array<[number,number]> {
 if(!center)return [];
 const [baseX,baseY]=defaultAreaRadius(city);
 const scale=points.reduce((max,[x,y])=>{
  if(!Number.isFinite(x)||!Number.isFinite(y))return max;
  const distance=Math.hypot((x-center[0])/baseX,(y-center[1])/baseY);
  return Math.max(max,distance);
 },1)*1.12;
 const [radiusX,radiusY]=[baseX*scale,baseY*scale];
 return Array.from({length:49},(_,i)=>{const angle=i/48*Math.PI*2;return [center[0]+radiusX*Math.cos(angle),center[1]+radiusY*Math.sin(angle)]});
}
/** Gentle schematic curves separate opposite directions without implying transport paths. */
function cityRouteCurve(from:[number,number],to:[number,number]):Array<[number,number]> {
 const start=maplibregl.MercatorCoordinate.fromLngLat(from),end=maplibregl.MercatorCoordinate.fromLngLat(to);
 const dx=end.x-start.x,dy=end.y-start.y;
 const control={x:(start.x+end.x)/2-dy*.16,y:(start.y+end.y)/2+dx*.16};
 return Array.from({length:25},(_,i)=>{
  if(i===0)return from;
  if(i===24)return to;
  const t=i/24,u=1-t;
  const point=new maplibregl.MercatorCoordinate(u*u*start.x+2*u*t*control.x+t*t*end.x,u*u*start.y+2*u*t*control.y+t*t*end.y).toLngLat();
  return [point.lng,point.lat];
 });
}
type MapPoint=[number,number];

function cityAreaFeature(city: string, center: MapPoint, members: Place[], status: PlanningStatus): Feature<Polygon> {
  const positions = members.flatMap((place) => {
    const position = routePosition([place.longitude ?? NaN, place.latitude ?? NaN]);
    return position ? [position] : [];
  });
  return {
    type: 'Feature',
    properties: { active: status !== 'saved', statusColor: STATUS_COLORS[status] },
    geometry: { type: 'Polygon', coordinates: [cityAreaPerimeter(city, positions, center)] },
  };
}

export function planningCityAreaFeatures(
  visits: ReadonlyArray<Pick<RoutePoint, 'name' | 'coordinates'>>,
  currentCity: string | undefined,
  places: Place[],
  selected: Set<string>,
  cityStatuses: ReturnType<typeof summarizeCityStops>,
): Feature<Polygon>[] {
  const visitCenters = new Map<string, MapPoint>();
  for (const visit of visits) {
    const center = routePosition(visit.coordinates);
    if (center && !visitCenters.has(visit.name)) visitCenters.set(visit.name, center);
  }

  const areas = [...visitCenters].map(([city, center]) =>
    cityAreaFeature(city, center, places.filter(place => place.city === city), cityStatuses[city]?.status ?? 'picked'),
  );
  if (currentCity && !visitCenters.has(currentCity)) {
    const center = cityMapCenter(currentCity, places);
    if (center) {
      const members = places.filter(place => place.city === currentCity);
      const status = cityStatuses[currentCity]?.status ?? (members.some(place => selected.has(place.id)) ? 'picked' : 'saved');
      areas.push(cityAreaFeature(currentCity, center, members, status));
    }
  }
  return areas;
}

function insideArea([x,y]:MapPoint,polygon:MapPoint[]):boolean {
 let inside=false;
 for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
  const [ax,ay]=polygon[i],[bx,by]=polygon[j];
  if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)inside=!inside;
 }
 return inside;
}
/** Remove the part inside an endpoint group, intersecting its actual rendered perimeter. */
function trimRouteStart(line:MapPoint[],polygon:MapPoint[]):MapPoint[] {
 if(!polygon.length||!line.length||!insideArea(line[0],polygon))return line;
 const outside=line.findIndex(point=>!insideArea(point,polygon));
 if(outside<0)return [];
 const [ax,ay]=line[outside-1],[bx,by]=line[outside],dx=bx-ax,dy=by-ay;
 for(let i=1;i<polygon.length;i++){
  const [cx,cy]=polygon[i-1],[ex,ey]=polygon[i],sx=ex-cx,sy=ey-cy;
  const cross=dx*sy-dy*sx;
  if(cross===0)continue;
  const t=((cx-ax)*sy-(cy-ay)*sx)/cross,u=((cx-ax)*dy-(cy-ay)*dx)/cross;
  if(t>=0&&t<=1&&u>=0&&u<=1)return [[ax+t*dx,ay+t*dy],...line.slice(outside)];
 }
 return line.slice(outside);
}
function routeOutsideGroups(line:MapPoint[],fromArea:MapPoint[],toArea:MapPoint[]):MapPoint[] {
 if(!fromArea.length&&!toArea.length)return line;
 // Clip in Mercator space so endpoints match the map's projected polygon edges.
 const project=(point:MapPoint):MapPoint=>{const p=maplibregl.MercatorCoordinate.fromLngLat(point);return [p.x,p.y]};
 const startTrimmed=trimRouteStart(line.map(project),fromArea.map(project));
 const trimmed=trimRouteStart([...startTrimmed].reverse(),toArea.map(project)).reverse();
 return trimmed.map(([x,y])=>{const p=new maplibregl.MercatorCoordinate(x,y).toLngLat();return [p.lng,p.lat]});
}
/** Connect adjacent planned stops only; unresolved stops must leave a gap. */
export function cityRouteFeatures(stops:ReadonlyArray<{city:string}>,places:Place[]):FeatureCollection<LineString> {
 const features:FeatureCollection<LineString>['features']=[];
 const boundaries=new Map<string,MapPoint[]>();
 for(const {city} of stops){
  if(boundaries.has(city))continue;
  const members=places.filter(p=>p.city===city),center=cityMapCenter(city,places);
  boundaries.set(city,members.length&&center?cityAreaPerimeter(city,members.flatMap(p=>p.longitude!=null&&p.latitude!=null?[[p.longitude,p.latitude] as MapPoint]:[]),center):[]);
 }
 for(let i=1;i<stops.length;i++){
  const from=cityMapCenter(stops[i-1].city,places),to=cityMapCenter(stops[i].city,places);
  if(!from||!to||(from[0]===to[0]&&from[1]===to[1]))continue;
  const coordinates=routeOutsideGroups(cityRouteCurve(from,to),boundaries.get(stops[i-1].city)!,boundaries.get(stops[i].city)!);
  if(coordinates.length<2)continue;
  features.push({type:'Feature',properties:{from:stops[i-1].city,to:stops[i].city},geometry:{type:'LineString',coordinates}});
 }
 return {type:'FeatureCollection',features};
}
const empty: FeatureCollection = { type: 'FeatureCollection', features: [] };
const noRouteStops:ReadonlyArray<{city:string}>=[];
const routeColor='#527cc4';
const noCityStatuses:ReturnType<typeof summarizeCityStops>={};
const browseAreaOpacity: maplibregl.ExpressionSpecification = ['case', ['get', 'active'], 0.10, 0.03];
const planningAreaOpacity: maplibregl.ExpressionSpecification = ['interpolate', ['linear'], ['zoom'],
  4, 0.02,
  6, ['case', ['get', 'active'], 0.075, 0.04],
  7.5, ['case', ['get', 'active'], 0.10, 0.055],
  11, ['case', ['get', 'active'], 0.10, 0.055],
  15, 0.02,
  17, 0.01,
];
const planningAreaEdgeOpacity: maplibregl.ExpressionSpecification = ['interpolate', ['linear'], ['zoom'],
  4, 0.2, 6, 0.75, 7.5, 1, 11, 1, 15, 0.3,
];
function routeArrowImage():ImageData {
 const canvas=document.createElement('canvas');canvas.width=24;canvas.height=24;
 const context=canvas.getContext('2d')!;
 context.strokeStyle=routeColor;context.lineWidth=2.5;context.lineCap='round';context.lineJoin='round';
 context.beginPath();context.moveTo(8,5);context.lineTo(15,12);context.lineTo(8,19);context.stroke();
 return context.getImageData(0,0,24,24);
}
type DesignMapProps = {
  places: Place[];
  selected: Set<string>;
  city?: string;
  onCity?: (city: string) => void;
  onPlace?: (place: Place) => void;
  focusedPlaceId?: string;
  bottomInset?: number;
  leftInset?: number;
  className?: string;
  route?: boolean;
  routeStops?: ReadonlyArray<{ city: string }>;
  cityStatuses?: ReturnType<typeof summarizeCityStops>;
  showInformation?: boolean;
  palette?: 'stone' | 'sage' | 'sand' | 'original' | 'journey';
  workspace?: TripWorkspace;
};

const defaultCenter: MapPoint = [137.5, 35.8];
const noPoints: RoutePoint[] = [];
const levels = ['trip', 'city', 'day'] as const;
const levelLabels = { trip: 'Trip', city: 'City', day: 'Day' };

function subscribeToConnection(onChange: () => void) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

function isOffline() {
  return navigator.onLine === false;
}

export function DesignMap({
  places, selected, city, onCity, onPlace, focusedPlaceId, bottomInset = 0, leftInset = 0,
  className = '', route = false, routeStops = noRouteStops, cityStatuses = noCityStatuses,
  palette, showInformation = true, workspace,
}: DesignMapProps) {
  const host = useRef<HTMLDivElement>(null);
  const statusPopup = useRef<maplibregl.Popup | null>(null);
  const originalPaint = useRef(new Map<string, unknown>());
  const [readyMap, setReadyMap] = useState<maplibregl.Map | null>(null);
  const [failed, setFailed] = useState(false);
  const [tileError, setTileError] = useState(false);
  const [hasTiles, setHasTiles] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [browseRouteChoice, setBrowseRouteChoice] = useState<boolean | null>(null);
  const [browseLevel, setBrowseLevel] = useState<'trip' | 'city'>('trip');
  const offline = useSyncExternalStore(subscribeToConnection, isOffline);

  const planning = workspace?.planning ?? false;
  const level = workspace?.planning ? workspace.level : browseLevel;
  const routeScope = level === 'trip' ? 'trip' : 'day';
  const showBrowseRoute = browseRouteChoice ?? (routeScope === 'trip' && !!workspace?.visits.length);
  const showWorkspaceRoute = !!workspace && (planning || showBrowseRoute);
  const points = (routeScope === 'trip' ? workspace?.visits : workspace?.stops) ?? noPoints;
  const selectRoutePoint = routeScope === 'trip' ? workspace?.selectVisit : workspace?.selectStop;
  const activeId = routeScope === 'trip' ? workspace?.visitId : workspace?.activeId;
  const showSavedPlaces = workspace?.showSaved ?? false;
  const workspaceCity = workspace?.city;
  const focused = !planning && focusedPlaceId ? places.find(p => p.id === focusedPlaceId) : undefined;
  const focusPosition = focused ? routePosition([focused.longitude ?? NaN, focused.latitude ?? NaN]) : null;
  const focusKey = focusPosition && focused ? [focused.id, ...focusPosition].join(':') : null;

  const callbacks = useRef({ onCity, onPlace, places, workspace });
  callbacks.current = { onCity, onPlace, places, workspace };
  const insets = useRef({ leftInset, bottomInset });
  insets.current = { leftInset, bottomInset };
  const getOffset = (): MapPoint => [insets.current.leftInset / 2, -insets.current.bottomInset / 2];

  const appliedCamera = useRef<{ map: maplibregl.Map; city?: string; focusKey: string | null; planning: boolean; fitKey?: number; width: number; height: number; fitted: boolean } | null>(null);
  const planEntryPending = useRef(false);
  const updateCamera = useRef<(m: maplibregl.Map) => void>(() => {});
  updateCamera.current = (m) => {
    if (!planning) planEntryPending.current = true;
    const enteringPlan = planning && planEntryPending.current;
    if (enteringPlan && m.isEasing()) m.stop();
    const { clientWidth, clientHeight } = m.getContainer();
    // Keep the entry check and fit request pending while the mobile sheet covers the map.
    if (!clientWidth || !clientHeight) return;
    const previous = appliedCamera.current?.map === m ? appliedCamera.current : null;
    // A pin click can update the visit before the router switches to Plan.
    // Only the planning view can consume that pending camera request.
    const fitKey = planning ? workspace?.fitKey : previous?.fitKey ?? 0;
    const sameFit = previous?.fitKey === fitKey;
    const resized = previous && (previous.width !== clientWidth || previous.height !== clientHeight);
    const fitted = planning && (!sameFit || (!enteringPlan && !!previous?.fitted));
    const camera = { map: m, city, focusKey, planning, fitKey, width: clientWidth, height: clientHeight, fitted };
    appliedCamera.current = camera;
    if (planning && workspace) {
      planEntryPending.current = false;
      const needsFit = !sameFit || (fitted && resized);
      if (!needsFit && !enteringPlan) return;
      // The view can change the container size before ResizeObserver runs.
      if (enteringPlan) m.resize();
      const { bounds, maxZoom } = workspaceFit(workspace, places);
      if (!bounds || (!needsFit && workspaceBoundsVisible(m, bounds, clientWidth, clientHeight))) return;
      camera.fitted = true;
      const [sw, ne] = bounds;
      if (sw[0] === ne[0] && sw[1] === ne[1]) {
        m.jumpTo({ center: sw, zoom: maxZoom });
      } else {
        const side = Math.min(86, Math.floor(clientWidth * 0.21));
        m.fitBounds(bounds, {
          padding: { left: side, right: side, top: Math.min(64, clientHeight * 0.2), bottom: Math.min(68, clientHeight * 0.25) },
          maxZoom,
          duration: 0,
        });
      }
      return;
    }
    // A view change restores the existing camera. Browse actions after the
    // change can focus an individual place or city as usual.
    if (previous?.planning) return;
    if (focusPosition && focusKey !== previous?.focusKey) {
      m.easeTo({ center: focusPosition, zoom: Math.max(12, m.getZoom()), offset: getOffset(), duration: 400 });
    } else if (!previous || city !== previous.city) {
      const center = city ? cityMapCenter(city, places) : undefined;
      m.easeTo({ center: center ?? defaultCenter, zoom: center ? 9.2 : 5.8, offset: getOffset(), duration: 400 });
    }
  };

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let m: maplibregl.Map;
    try {
      m = new maplibregl.Map({
        container, style: 'https://tiles.openfreemap.org/styles/positron', center: defaultCenter,
        zoom: 5.8, attributionControl: { compact: true }, cooperativeGestures: true,
        locale: { 'NavigationControl.ResetBearing': 'Reset rotation and tilt' },
      });
    } catch {
      setFailed(true);
      return;
    }
    let live = true;
    let loaded = false;
    let tileReceived = false;
    let previousZoom = m.getZoom();
    const timeout = window.setTimeout(() => setFailed(true), 15000);
    m.getCanvas().setAttribute('aria-label', 'Interactive trip map');
    m.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'top-right');
    m.addControl(locationControl(getOffset, (message) => { if (live) setLocationError(message); }), 'top-right');

    // Keep an explicit overview fitted across drawer and viewport changes
    // until the user takes control of the camera.
    m.on('movestart', (event) => {
      if (event.originalEvent && appliedCamera.current) appliedCamera.current.fitted = false;
    });
    m.on('zoomend', (event) => {
      const zoom = m.getZoom();
      const lastZoom = previousZoom;
      previousZoom = zoom;
      setBrowseLevel((current) => browseRouteLevel(current, zoom));
      const current = callbacks.current.workspace;
      if (!current || !event.originalEvent) return;
      const next = levelAfterZoom(current.level, lastZoom, zoom);
      if (next !== current.level) current.setLevel(next, false);
    });
    m.on('sourcedata', (event) => {
      if (tileReceived || event.sourceId?.startsWith('dk-') || event.sourceId === routeSource) return;
      if (event.tile?.state === 'loaded') {
        tileReceived = true;
        setHasTiles(true);
      }
    });
    m.on('error', (event) => {
      if ('sourceId' in event) {
        if (typeof event.sourceId === 'string' && !event.sourceId.startsWith('dk-') && event.sourceId !== routeSource) {
          setTileError(true);
        }
      } else if (!loaded) {
        setFailed(true);
      }
    });
    m.on('webglcontextlost', () => setContextLost(true));
    m.on('webglcontextrestored', () => setContextLost(false));
    m.on('load', () => {
      loaded = true;
      window.clearTimeout(timeout);
      for (const id of ['areas', 'points', 'route']) m.addSource('dk-' + id, { type: 'geojson', data: empty });
      m.addLayer({ id: 'dk-area-fill', type: 'fill', source: 'dk-areas', paint: {
        'fill-color': ['get', 'statusColor'], 'fill-opacity': browseAreaOpacity,
      } });
      m.addLayer({ id: 'dk-area-edge', type: 'line', source: 'dk-areas', paint: {
        'line-color': ['get', 'statusColor'], 'line-width': 1.5, 'line-dasharray': [3, 3],
      } });
      m.addLayer({ id: 'dk-route-line', type: 'line', source: 'dk-route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: {
        'line-color': routeColor, 'line-width': 1.2, 'line-opacity': 0.65,
      } });
      m.addImage('dk-route-arrow', routeArrowImage(), { pixelRatio: 2 });
      m.addLayer({ id: 'dk-route-arrows', type: 'symbol', source: 'dk-route', layout: {
        'symbol-placement': 'line', 'symbol-spacing': 130, 'icon-image': 'dk-route-arrow', 'icon-rotation-alignment': 'map',
        'icon-keep-upright': false, 'icon-ignore-placement': true, 'icon-padding': 8,
      }, paint: { 'icon-opacity': 0.85 } });
      m.addLayer({ id: 'dk-dots', type: 'circle', source: 'dk-points', filter: ['==', ['get', 'place'], true], paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'],
          3, ['case', ['get', 'context'], 2, ['get', 'focused'], 3, 1.5],
          6, ['case', ['get', 'context'], 2, ['get', 'focused'], 4, 2.5],
          10, ['case', ['get', 'context'], 3, ['get', 'focused'], 7, 4.5],
          14, ['case', ['get', 'context'], 4, ['get', 'focused'], 11, 7]],
        'circle-color': ['case', ['get', 'selected'], STATUS_COLORS.picked, '#ffffff'],
        'circle-stroke-color': ['case', ['get', 'focused'], '#263b59', STATUS_COLORS.saved],
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'],
          3, ['case', ['get', 'focused'], 3, 0.6],
          10, ['case', ['get', 'focused'], 3, 1.5],
          14, ['case', ['get', 'focused'], 3, 2]],
        'circle-opacity': ['case', ['get', 'context'], 0.7, 1],
        'circle-stroke-opacity': ['case', ['get', 'context'], 0.7, 1],
      } });
      m.addLayer({ id: 'dk-city-status', type: 'circle', source: 'dk-points', filter: ['==', ['get', 'place'], false], paint: {
        'circle-radius': 4, 'circle-color': ['get', 'statusColor'],
        'circle-stroke-color': ['case', ['get', 'viewed'], '#263b59', '#ffffff'],
        'circle-stroke-width': ['case', ['get', 'viewed'], 2, 1.5],
      } });
      m.addLayer({ id: 'dk-labels', type: 'symbol', source: 'dk-points',
        filter: ['all', ['==', ['get', 'place'], true], ['==', ['get', 'context'], false]], minzoom: 8,
        layout: {
          'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 13,
          'text-variable-anchor': ['top', 'bottom', 'left', 'right'], 'text-radial-offset': 0.8, 'text-justify': 'auto',
        }, paint: { 'text-color': '#263b59', 'text-halo-color': '#ffffff', 'text-halo-width': 2 },
      });
      // Later symbol layers take precedence during placement.
      m.addLayer({ id: 'dk-city-labels', type: 'symbol', source: 'dk-points', filter: ['==', ['get', 'place'], false], layout: {
        'symbol-sort-key': ['case', ['get', 'planned'], 0, 1],
        'text-field': ['step', ['zoom'], ['get', 'city'], 5, ['get', 'label']],
        'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 3, 11, 7, 14],
        'text-padding': 2, 'text-variable-anchor': ['top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'],
        'text-radial-offset': 0.8, 'text-justify': 'auto',
      }, paint: { 'text-color': '#263b59', 'text-halo-color': '#ffffff', 'text-halo-width': 3 } });
      addRouteLayers(m);
      // MapLibre cannot see the HTML visit buttons. Reserve their footprint
      // during symbol placement so city names do not run under the pins.
      m.addImage('dk-visit-space', { width: 36, height: 34, data: new Uint8Array(36 * 34 * 4) });
      m.addLayer({ id: 'dk-visit-space', type: 'symbol', source: 'dk-points',
        filter: ['has', 'visitPin'],
        layout: { 'icon-image': 'dk-visit-space', 'icon-allow-overlap': true, 'icon-ignore-placement': false },
      });

      const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: true, offset: 12 });
      statusPopup.current = popup;
      for (const layer of ['dk-city-status', 'dk-city-labels']) {
        m.on('mousemove', layer, (event) => {
          const feature = event.features?.[0];
          if (feature?.geometry.type !== 'Point' || callbacks.current.workspace?.planning) return;
          popup.setLngLat(feature.geometry.coordinates as MapPoint)
            .setText(`${feature.properties.city}. ${feature.properties.detail}`).addTo(m);
        });
        m.on('mouseleave', layer, () => popup.remove());
      }
      m.on('click', (event) => {
        const [feature] = m.queryRenderedFeatures(event.point, { layers: ['dk-labels', 'dk-dots', 'dk-city-labels', 'dk-city-status'] });
        if (!feature) return;
        const { properties } = feature;
        const current = callbacks.current;
        if (properties.place) {
          if (current.workspace?.planning) {
            if (current.workspace.showSaved) current.workspace.selectPlace(properties.id);
          } else {
            const place = current.places.find(p => p.id === properties.id);
            if (place) current.onPlace?.(place);
          }
        } else if (!current.workspace?.planning) {
          current.onCity?.(properties.city);
        }
      });
      for (const layer of ['dk-dots', 'dk-labels', 'dk-city-labels', 'dk-city-status']) {
        m.on('mouseenter', layer, () => { m.getCanvas().style.cursor = 'pointer'; });
        m.on('mouseleave', layer, () => { m.getCanvas().style.cursor = ''; });
      }
      setFailed(false);
      setReadyMap(m);
    });
    const resize = new ResizeObserver(() => {
      m.resize();
      if (loaded) updateCamera.current(m);
    });
    resize.observe(container);
    return () => {
      live = false;
      window.clearTimeout(timeout);
      resize.disconnect();
      originalPaint.current.clear();
      m.remove();
      statusPopup.current = null;
    };
  }, []);

  useEffect(() => {
    if (readyMap) updateCamera.current(readyMap);
  }, [readyMap, planning, workspace?.fitKey, city, focusKey]);

  const visits = workspace?.visits;
  const stops = workspace?.stops;

  useEffect(() => {
    if (!readyMap) return;
    readyMap.setPaintProperty('dk-area-fill', 'fill-opacity', planning ? planningAreaOpacity : browseAreaOpacity);
    readyMap.setPaintProperty('dk-area-edge', 'line-opacity', planning ? planningAreaEdgeOpacity : 1);
  }, [readyMap, planning]);

  useEffect(() => {
    if (!readyMap || !planning) return;
    readyMap.getSource<maplibregl.GeoJSONSource>('dk-areas')?.setData({
      type: 'FeatureCollection',
      features: planningCityAreaFeatures(visits ?? noPoints, workspaceCity, places, selected, cityStatuses),
    });
  }, [readyMap, planning, visits, workspaceCity, places, selected, cityStatuses]);

  useEffect(() => {
    if (!readyMap) return;
    if (planning) statusPopup.current?.remove();
    const plannedCities = new Set(routeStops.map(stop => stop.city));
    const groups = planning ? [] : [...new Set([...places.map(p => p.city), ...plannedCities])];
    const pointFeatures: FeatureCollection['features'] = [];
    const areas: FeatureCollection['features'] = [];
    const routeCities = new Set<string>();
    if (showWorkspaceRoute && routeScope === 'trip') {
      for (const visit of visits ?? []) {
        const coordinates = routePosition(visit.coordinates);
        if (!coordinates || routeCities.has(visit.name)) continue;
        routeCities.add(visit.name);
        pointFeatures.push({ type: 'Feature', properties: { visitPin: true }, geometry: { type: 'Point', coordinates } });
      }
    }
    const routePlaceIds = new Set(showWorkspaceRoute && routeScope === 'day'
      ? stops?.filter(stop => routePosition(stop.coordinates)).map(stop => stop.place?.id ?? stop.activity.placeId) : []);
    for (const c of groups) {
      const center = cityMapCenter(c, places);
      if (!center) continue;
      const members = places.filter(p => p.city === c);
      const chosen = members.filter(p => selected.has(p.id)).length;
      const summary = cityStatuses[c];
      const status = summary?.status ?? (plannedCities.has(c) || chosen > 0 ? 'picked' : 'saved');
      const statusColor = STATUS_COLORS[status];
      areas.push(cityAreaFeature(c, center, members, status));
      if (!routeCities.has(c)) {
        const detail = summary ? `Accommodation: ${summary.label}. ${summary.detail}` : chosen ? `${chosen} picked places` : 'Saved ideas';
        pointFeatures.push({
          type: 'Feature',
          properties: { city: c, place: false, planned: plannedCities.has(c), statusColor, viewed: c === city, detail, label: members.length ? `${c}\n${members.length} saved` : c },
          geometry: { type: 'Point', coordinates: center },
        });
      }
    }
    const showPlaces = !planning || (level !== 'trip' && showSavedPlaces);
    for (const p of showPlaces ? places : []) {
      if ((planning && workspaceCity && p.city !== workspaceCity) || routePlaceIds.has(p.id)) continue;
      const coordinates = routePosition([p.longitude ?? NaN, p.latitude ?? NaN]);
      if (!coordinates) continue;
      pointFeatures.push({
        type: 'Feature',
        properties: { id: p.id, place: true, context: planning, selected: selected.has(p.id), focused: p.id === focused?.id, label: p.name },
        geometry: { type: 'Point', coordinates },
      });
    }
    readyMap.getSource<maplibregl.GeoJSONSource>('dk-points')?.setData({ type: 'FeatureCollection', features: pointFeatures });
    if (!planning) readyMap.getSource<maplibregl.GeoJSONSource>('dk-areas')?.setData({ type: 'FeatureCollection', features: areas });
  }, [readyMap, places, selected, city, routeStops, cityStatuses, focused?.id, planning, level, workspaceCity, showSavedPlaces, showWorkspaceRoute, routeScope, visits, stops]);

  const workspaceRoute = !!workspace;
  useEffect(() => {
    readyMap?.getSource<maplibregl.GeoJSONSource>('dk-route')?.setData(workspaceRoute ? empty : cityRouteFeatures(routeStops, places));
  }, [readyMap, places, routeStops, workspaceRoute]);

  useEffect(() => {
    if (!readyMap || !palette) return;
    const tones = {
      journey: { land: '#f7f5ef', water: '#b8dce3' }, stone: { land: '#eeeae3', water: '#c8d1cc' },
      sage: { land: '#e9ede3', water: '#bdcfc7' }, sand: { land: '#f2e7d5', water: '#cad6ca' },
      original: { land: '#fafafa', water: '#cdd0d2' },
    };
    const tone = tones[palette];
    const paint = (id: string, key: string, value: unknown) => {
      const cacheKey = id + '/' + key;
      if (!originalPaint.current.has(cacheKey)) originalPaint.current.set(cacheKey, readyMap.getPaintProperty(id, key) ?? null);
      readyMap.setPaintProperty(id, key, palette === 'original' ? originalPaint.current.get(cacheKey) : value);
    };
    for (const layer of readyMap.getStyle().layers) {
      if (layer.type === 'background') paint(layer.id, 'background-color', tone.land);
      else if (layer.type === 'fill' && layer['source-layer'] === 'water') paint(layer.id, 'fill-color', tone.water);
      else if (palette === 'journey' && layer.type === 'fill' && layer['source-layer'] === 'park') paint(layer.id, 'fill-color', '#d4e4c3');
    }
  }, [readyMap, palette]);

  const unavailable = offline ? 'Map unavailable offline.'
    : failed || contextLost || (tileError && !hasTiles) ? 'Map unavailable. Check your connection or try a browser with WebGL.' : undefined;
  const fallback = unavailable ?? (!readyMap ? 'Loading map…' : undefined);
  const unresolvedCities = workspace ? [] : unresolvedRouteCities(routeStops, places);
  const unknown = places.filter(p => (!city || p.city === city) && (p.latitude == null || p.longitude == null)).length;
  return (
    <div className={`dk-map ${className}`}>
      <div ref={host} className="dk-map-canvas" inert={!!unavailable} data-unavailable={!!unavailable} />
      {workspace && (
        <div className="dk-map-tools">
          {planning ? (
            <>
              <div className="dk-map-segments" role="group" aria-label="Map level">
                {levels.map(next => (
                  <button type="button" key={next} aria-pressed={level === next} onClick={() => workspace.setLevel(next, true)}>
                    {levelLabels[next]}
                  </button>
                ))}
              </div>
              {level !== 'trip' && (
                <button type="button" aria-pressed={workspace.showSaved} onClick={() => workspace.setShowSaved(!workspace.showSaved)}>
                  Show saved places
                </button>
              )}
            </>
          ) : (
            <button type="button" aria-pressed={showBrowseRoute} onClick={() => setBrowseRouteChoice(!showBrowseRoute)}>
              {routeScope === 'day' && workspace.date ? `Route on ${shortDate(workspace.date)}` : 'Trip route'}
            </button>
          )}
        </div>
      )}
      {!unavailable && locationError && <p className="dk-location-error" role="status">{locationError}</p>}
      {!unavailable && readyMap && tileError && <p className="dk-map-notice" role="status">Some map details are unavailable.</p>}
      {!!unresolvedCities.length && <p className="dk-route-warning" role="status">Route incomplete. Edit these stays to use one mapped city or city area. {unresolvedCities.join(', ')}.</p>}
      {fallback && !showWorkspaceRoute && <p className="dk-map-error" role="status">{fallback}{unavailable && ' You can still browse and select places.'}</p>}
      {!unavailable && (!planning || level === 'city') && (
        showInformation || planning ? (
          <details className="dk-map-key">
            <summary><span className="dk-key-dot" />Map information</summary>
            <p>Dashed shapes show approximate planning areas.</p>
            {!planning && <p>{unknown} places in this view still need exact coordinates. City counts include them.</p>}
            {!workspace && (route || routeStops.length > 1) && <p>Arrows show planned city order.</p>}
          </details>
        ) : (
          <details className="dk-map-key dk-status-key">
            <summary>Map key</summary>
            <ul>{([['saved', 'Saved idea'], ['picked', 'Picked / not booked'], ['partial', 'Partly booked'], ['booked', 'Booked']] as const).map(([status, label]) => (
              <li key={status}><span style={{ background: STATUS_COLORS[status] }} aria-hidden="true" />{label}</li>
            ))}</ul>
            <p>City booking status covers accommodation across all stays.</p>
            {!workspace && <p>Blue arrows show planned city order.</p>}
          </details>
        )
      )}
      {workspace && selectRoutePoint && (
        <RouteMap map={readyMap} points={points} activeId={activeId ?? null} onSelect={selectRoutePoint}
          scope={routeScope} visible={showWorkspaceRoute} fallback={fallback} revealKey={workspace.revealKey}
          revealSelection={planning} />
      )}
    </div>
  );
}
