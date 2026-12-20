import { type CSSProperties, type KeyboardEvent, type PointerEvent, useCallback, useEffect, useRef, useState } from "react";

type Snap = "collapsed" | "half" | "full";
const snaps: Snap[] = ["collapsed", "half", "full"];
const handleHeight = 52;
const defaultWidth = 400;
const minimumWidth = 280;
const maximumWidth = 640;
const minimumMapWidth = 320;
const mobileQuery = "(max-width: 640px)";
const shortPhoneQuery = "(max-width: 960px) and (max-height: 480px) and (orientation: landscape) and (pointer: coarse)";

export function drawerHeight(snap: Snap, available: number) {
  if (snap === "full") return available;
  const height = snap === "collapsed" ? handleHeight : Math.round(available / 2);
  return Math.min(available, Math.max(handleHeight, height));
}

export function usePlacesDrawer(editing: boolean) {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(() => window.matchMedia(mobileQuery).matches);
  const [shortPhone, setShortPhone] = useState(() => window.matchMedia(shortPhoneQuery).matches);
  const [available, setAvailable] = useState({ width: 1024, height: 600 });
  const [preferredWidth, setPreferredWidth] = useState(defaultWidth);
  const [collapsed, setCollapsed] = useState(false);
  const [preferredSnap, setSnap] = useState<Snap>("half");
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const sheetDrag = useRef<{ pointerId: number; y: number; height: number; moved: boolean } | null>(null);
  const sidebarDrag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const skipClick = useRef(false);

  useEffect(() => {
    const media = window.matchMedia(mobileQuery);
    const shortMedia = window.matchMedia(shortPhoneQuery);
    const update = () => {
      sheetDrag.current = null;
      sidebarDrag.current = null;
      setDragHeight(null);
      setNarrow(media.matches);
      setShortPhone(shortMedia.matches);
    };
    media.addEventListener("change", update);
    shortMedia.addEventListener("change", update);
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setAvailable({ width, height });
    });
    if (workspaceRef.current) observer.observe(workspaceRef.current);
    return () => {
      media.removeEventListener("change", update);
      shortMedia.removeEventListener("change", update);
      observer.disconnect();
    };
  }, []);

  const open = useCallback(() => {
    setCollapsed(false);
    setSnap(current => current === "collapsed" ? "half" : current);
  }, []);

  const maxWidth = Math.max(0, Math.min(maximumWidth, Math.floor(available.width - minimumMapWidth)));
  const minWidth = Math.min(minimumWidth, maxWidth);
  const clampWidth = (width: number) => Math.max(minWidth, Math.min(maxWidth, Math.round(width)));
  const width = clampWidth(preferredWidth);
  const mobile = narrow || (shortPhone && editing);
  const fullEditor = mobile && editing;
  const snap = fullEditor ? "full" : preferredSnap;
  const height = drawerHeight(snap, available.height);
  const clampHeight = (height: number) => Math.max(
    drawerHeight("collapsed", available.height),
    Math.min(drawerHeight("full", available.height), height),
  );
  const sheetHeight = fullEditor ? height : clampHeight(dragHeight ?? height);
  const cancelSheetDrag = () => {
    sheetDrag.current = null;
    setDragHeight(null);
  };
  const cancelSidebarDrag = () => { sidebarDrag.current = null; };

  return {
    workspaceRef, mobile, collapsed, snap, open, fullEditor,
    mapCovered: mobile && sheetHeight === available.height,
    toggle: () => setCollapsed(current => !current),
    style: {
      "--sheet-height": `${sheetHeight}px`,
      "--sidebar-width": `${width}px`,
    } as CSSProperties,
    handle: {
      onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
        if (skipClick.current && event.detail > 0) {
          skipClick.current = false;
          return;
        }
        setSnap(current => snaps[(snaps.indexOf(current) + 1) % snaps.length]);
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        const { key } = event;
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(key)) return;
        event.preventDefault();
        setSnap(current => {
          if (key === "Home") return "collapsed";
          if (key === "End") return "full";
          const next = snaps.indexOf(current) + (key === "ArrowUp" ? 1 : -1);
          return snaps[Math.max(0, Math.min(snaps.length - 1, next))];
        });
      },
      onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0 || sheetDrag.current) return;
        skipClick.current = false;
        sheetDrag.current = { pointerId: event.pointerId, y: event.clientY, height, moved: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
        const start = sheetDrag.current;
        if (start?.pointerId !== event.pointerId) return;
        const delta = start.y - event.clientY;
        if (Math.abs(delta) > 5) start.moved = true;
        if (start.moved) setDragHeight(clampHeight(start.height + delta));
      },
      onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
        const start = sheetDrag.current;
        if (start?.pointerId !== event.pointerId) return;
        if (start.moved) {
          const next = start.height + start.y - event.clientY;
          setSnap(snaps.reduce((best, candidate) =>
            Math.abs(drawerHeight(candidate, available.height) - next) <
            Math.abs(drawerHeight(best, available.height) - next) ? candidate : best));
          skipClick.current = true;
        }
        cancelSheetDrag();
      },
      onPointerCancel: cancelSheetDrag,
      onLostPointerCapture: cancelSheetDrag,
    },
    resizer: {
      "aria-valuemin": minWidth,
      "aria-valuemax": maxWidth,
      "aria-valuenow": width,
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        const { key } = event;
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
        event.preventDefault();
        if (key === "Home") setPreferredWidth(minWidth);
        else if (key === "End") setPreferredWidth(maxWidth);
        else setPreferredWidth(clampWidth(width + (key === "ArrowRight" ? 24 : -24)));
      },
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || sidebarDrag.current) return;
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        sidebarDrag.current = { pointerId: event.pointerId, x: event.clientX, width };
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        const start = sidebarDrag.current;
        if (start?.pointerId !== event.pointerId) return;
        setPreferredWidth(clampWidth(start.width + event.clientX - start.x));
      },
      onPointerUp: cancelSidebarDrag,
      onPointerCancel: cancelSidebarDrag,
      onLostPointerCapture: cancelSidebarDrag,
    },
  };
}
