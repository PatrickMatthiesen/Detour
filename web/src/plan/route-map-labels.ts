export type MapBox = { x: number; y: number; width: number; height: number };

type MapLabel = {
  pin: MapBox;
  width: number;
  height: number;
  priority: number;
};

const clearance = 4;
const labelGap = 7;
const pinSearchRadius = 3;
// Subtracting fractional map coordinates can round a clearance edge inward.
const subpixelTolerance = 1e-7;

export function overlaps(a: MapBox, b: MapBox) {
  return Math.abs(a.x - b.x) + subpixelTolerance < (a.width + b.width) / 2 + clearance
    && Math.abs(a.y - b.y) + subpixelTolerance < (a.height + b.height) / 2 + clearance;
}

export function placeRoutePins(
  pins: MapBox[],
  obstacles: MapBox[],
  viewport: { width: number; height: number },
) {
  const staysAtAnchor = ({ x, y, width, height }: MapBox) => x < 0 || x > viewport.width
    || y < 0 || y > viewport.height || width > viewport.width || height > viewport.height;
  // Partially visible pins outside the viewport can still block a candidate.
  const taken = [...obstacles, ...pins.filter(staysAtAnchor)];

  return pins.map((pin) => {
    const { width, height } = pin;
    if (staysAtAnchor(pin)) return pin;

    const x = Math.min(viewport.width - width / 2, Math.max(width / 2, pin.x));
    const y = Math.min(viewport.height - height / 2, Math.max(height / 2, pin.y));
    const nearest = { x, y, width, height };
    if (!taken.some((blocker) => overlaps(nearest, blocker))) {
      taken.push(nearest);
      return nearest;
    }

    const radiusX = (width + clearance) * pinSearchRadius;
    const radiusY = (height + clearance) * pinSearchRadius;
    const minX = Math.max(width / 2, x - radiusX);
    const maxX = Math.min(viewport.width - width / 2, x + radiusX);
    const minY = Math.max(height / 2, y - radiusY);
    const maxY = Math.min(viewport.height - height / 2, y + radiusY);
    const candidateXs = new Set([x]);
    const nearby = [];
    for (const blocker of taken) {
      const horizontal = (width + blocker.width) / 2 + clearance;
      const vertical = (height + blocker.height) / 2 + clearance;
      const left = blocker.x - horizontal;
      const right = blocker.x + horizontal;
      const top = blocker.y - vertical;
      const bottom = blocker.y + vertical;
      if (right <= minX || left >= maxX || bottom <= minY || top >= maxY) continue;

      nearby.push({ left, right, top, bottom });
      if (left >= minX) candidateXs.add(left);
      if (right <= maxX) candidateXs.add(right);
    }
    nearby.sort((a, b) => a.top - b.top);

    let placement = pin;
    let bestDistance = Infinity;
    for (const candidateX of candidateXs) {
      const horizontalDistance = (candidateX - pin.x) ** 2;
      if (horizontalDistance >= bestDistance) continue;

      // Merge the blocked y ranges at this x and find the range covering the anchor.
      let blockedTop = y;
      let blockedBottom = -Infinity;
      for (const { left, right, top, bottom } of nearby) {
        if (top >= Math.max(y, blockedBottom)) break;
        if (candidateX <= left || candidateX >= right) continue;
        if (top >= blockedBottom) blockedTop = top;
        blockedBottom = Math.max(blockedBottom, bottom);
      }

      const candidateYs = blockedBottom > y ? [blockedTop, blockedBottom] : [y];
      for (const candidateY of candidateYs) {
        if (candidateY < minY || candidateY > maxY) continue;
        const distance = horizontalDistance + (candidateY - pin.y) ** 2;
        if (distance >= bestDistance) continue;

        placement = { x: candidateX, y: candidateY, width, height };
        bestDistance = distance;
      }
    }
    taken.push(placement);
    return placement;
  });
}

export function placeRouteLabels(
  labels: MapLabel[],
  obstacles: MapBox[],
  viewport: { width: number; height: number },
) {
  const taken = [...obstacles, ...labels.map(({ pin }) => pin)];
  const ordered = labels.map((label, index) => ({ ...label, index }))
    .sort((a, b) => b.priority - a.priority);
  const placements = labels.map((): MapBox | undefined => undefined);

  for (const { pin, index, width, height } of ordered) {
    if (pin.x < 0 || pin.x > viewport.width || pin.y < 0 || pin.y > viewport.height) continue;

    const minX = clearance + width / 2;
    const maxX = viewport.width - minX;
    const minY = clearance + height / 2;
    const maxY = viewport.height - minY;
    const clampX = (x: number) => Math.min(maxX, Math.max(minX, x));
    const clampY = (y: number) => Math.min(maxY, Math.max(minY, y));
    const x = clampX(pin.x);
    const y = clampY(pin.y);
    const vertical = (pin.height + height) / 2 + labelGap;
    const horizontal = (pin.width + width) / 2 + labelGap;
    const below = pin.y + vertical;
    const above = pin.y - vertical;
    const right = pin.x + horizontal;
    const left = pin.x - horizontal;
    const candidates = [
      { x, y: below, width, height },
      { x, y: above, width, height },
      { x: right, y, width, height },
      { x: left, y, width, height },
    ];
    const fits = (box: MapBox) => box.x >= minX && box.x <= maxX
      && box.y >= minY && box.y <= maxY && !taken.some((blocker) => overlaps(box, blocker));
    let placement = candidates.find(fits);
    if (!placement) {
      // Slide toward each corner while keeping the gap from the pin's side.
      const corners = [];
      for (const direction of [-1, 1]) {
        const cornerX = clampX(pin.x + direction * pin.width / 2);
        const cornerY = clampY(pin.y + direction * pin.height / 2);
        // On narrow maps a return visit can be boxed in on both sides.
        // Keep at least a label gap of horizontal overlap with its pin.
        const edgeX = clampX(pin.x + direction * ((pin.width + width) / 2 - labelGap));
        corners.push(
          { x: cornerX, y: below, width, height },
          { x: cornerX, y: above, width, height },
          { x: right, y: cornerY, width, height },
          { x: left, y: cornerY, width, height },
          { x: edgeX, y: below, width, height },
          { x: edgeX, y: above, width, height },
        );
      }
      const distanceSquared = (box: MapBox) => (box.x - pin.x) ** 2 + (box.y - pin.y) ** 2;
      placement = corners.sort((a, b) => distanceSquared(a) - distanceSquared(b)).find(fits);
    }
    if (placement) {
      placements[index] = placement;
      taken.push(placement);
    }
  }
  return placements;
}
