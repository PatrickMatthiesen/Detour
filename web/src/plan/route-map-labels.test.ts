import { assert, expect, it } from "vitest";
import { overlaps, placeRouteLabels, placeRoutePins } from "./route-map-labels";

const viewport = { width: 351, height: 321 };

function label(x: number, y: number, width: number, priority = 0) {
  return { pin: { x, y, width: 30, height: 30 }, width, height: 24, priority };
}

it.each([
  { area: "the center", x: 175, y: 160 },
  { area: "the top left corner", x: 0, y: 0 },
  { area: "the top right zoom control", x: 350, y: 0 },
  { area: "the bottom right attribution control", x: 350, y: 320 },
])("keeps eight nearby pins separate at $area on mobile", ({ x, y }) => {
  const controls = [
    { x: 325, y: 40, width: 30, height: 60 },
    { x: 329, y: 299, width: 24, height: 24 },
  ];
  const pins = Array.from({ length: 8 }, (_, index) => ({
    x: x + index / 10, y: y + index / 10, width: 30, height: 30,
  }));

  const placements = placeRoutePins(pins, controls, viewport);

  placements.forEach((pin, index) => {
    expect(pin.x).toBeGreaterThanOrEqual(pin.width / 2);
    expect(pin.x).toBeLessThanOrEqual(viewport.width - pin.width / 2);
    expect(pin.y).toBeGreaterThanOrEqual(pin.height / 2);
    expect(pin.y).toBeLessThanOrEqual(viewport.height - pin.height / 2);
    expect(Math.abs(pin.x - pins[index].x)).toBeLessThanOrEqual(120);
    expect(Math.abs(pin.y - pins[index].y)).toBeLessThanOrEqual(120);
    expect([...controls, ...placements.slice(0, index)].some((box) => overlaps(pin, box))).toBe(false);
  });
});

it("keeps all six click targets inside the viewport and clear of the zoom control", () => {
  const viewport = { width: 288, height: 245 };
  const zoom = { x: 263, y: 39, width: 30, height: 58 };
  const pins = [[231, 33], [243, 36], [251, 28], [237, 26], [260, 44], [261, 24]]
    .map(([x, y]) => ({ x, y, width: 30, height: 30 }));

  const placements = placeRoutePins(pins, [zoom], viewport);

  expect(placements).toHaveLength(pins.length);
  placements.forEach((pin, index) => {
    expect(pin.x - pin.width / 2).toBeGreaterThanOrEqual(0);
    expect(pin.x + pin.width / 2).toBeLessThanOrEqual(viewport.width);
    expect(pin.y - pin.height / 2).toBeGreaterThanOrEqual(0);
    expect(pin.y + pin.height / 2).toBeLessThanOrEqual(viewport.height);
    expect(overlaps(pin, zoom), `Pin ${index + 1} overlaps the zoom control`).toBe(false);
    placements.slice(0, index).forEach((other, otherIndex) => {
      expect(overlaps(pin, other), `Pins ${index + 1} and ${otherIndex + 1} overlap`).toBe(false);
    });
  });
});

it("uses the nearest clearance edge for different-sized boxes at fractional coordinates", () => {
  const pin = { x: 38.2, y: 24.7, width: 20, height: 30 };
  const control = { x: 30.3, y: 25, width: 21.5, height: 40 };

  const [placement] = placeRoutePins([pin], [control], { width: 67, height: 50 });

  expect(placement.x).toBeCloseTo(55.05, 8);
  expect(placement.y).toBe(pin.y);
  expect(overlaps(placement, control)).toBe(false);
});

it("keeps offscreen pins at their projected positions during a pan", () => {
  const offscreen = { x: -1, y: 100, width: 30, height: 30 };
  const visible = { ...offscreen, x: 16 };

  const [placed, unshifted] = placeRoutePins([visible, offscreen], [], viewport);

  expect(unshifted).toEqual(offscreen);
  expect(overlaps(placed, offscreen)).toBe(false);
});

it("keeps the active Asakusa Shrine label clear of a nearby pin", () => {
  const nearby = label(175, 164, 75);
  const asakusa = label(175, 130, 120, 3);

  const [, placement] = placeRouteLabels([nearby, asakusa], [], viewport);

  expect(placement).toMatchObject({ x: 175, y: 96 });
});

it("keeps the active Tokyo repeat label near its pin when centered positions are blocked", () => {
  const viewport = { width: 390, height: 393 };
  const tokyo = {
    pin: { x: 309, y: 190, width: 52, height: 30 }, width: 48, height: 26, priority: 3,
  };
  const nearbyPins = [
    { x: 309, y: 149, width: 30, height: 30 }, // Nikko
    { x: 288, y: 224, width: 30, height: 30 }, // Hakone
    { x: 221, y: 210, width: 30, height: 30 }, // Nagoya
  ];

  const [placement] = placeRouteLabels([tokyo], nearbyPins, viewport);

  assert(placement);
  expect(Math.abs(placement.x - tokyo.pin.x)).toBeLessThanOrEqual(tokyo.pin.width / 2);
  expect(placement.y - tokyo.pin.y).toBe(35);
  expect(placement.x - placement.width / 2).toBeGreaterThanOrEqual(4);
  expect(placement.x + placement.width / 2).toBeLessThanOrEqual(viewport.width - 4);
  expect(placement.y - placement.height / 2).toBeGreaterThanOrEqual(4);
  expect(placement.y + placement.height / 2).toBeLessThanOrEqual(viewport.height - 4);
  expect([tokyo.pin, ...nearbyPins].some((pin) => overlaps(placement, pin))).toBe(false);
});

it("keeps the active Tokyo label visible and clear of obstacles on a 320 × 311 phone viewport", () => {
  const viewport = { width: 320, height: 311 };
  const tokyo = {
    pin: { x: 248, y: 149, width: 43, height: 30 }, width: 50, height: 27, priority: 3,
  };
  const obstacles = [
    { x: 253, y: 115, width: 30, height: 30 }, // Nikko
    { x: 236, y: 183, width: 30, height: 30 }, // Hakone
    { x: 181, y: 165, width: 30, height: 30 }, // Nagoya
    { x: 288, y: 130, width: 29, height: 29 }, // Map control
  ];

  const [placement] = placeRouteLabels([tokyo], obstacles, viewport);

  assert(placement);
  expect(placement.x - placement.width / 2).toBeGreaterThanOrEqual(4);
  expect(placement.x + placement.width / 2).toBeLessThanOrEqual(viewport.width - 4);
  expect(placement.y - placement.height / 2).toBeGreaterThanOrEqual(4);
  expect(placement.y + placement.height / 2).toBeLessThanOrEqual(viewport.height - 4);
  expect([tokyo.pin, ...obstacles].some((box) => overlaps(placement, box))).toBe(false);
});

it("places a label above its pin when the legend blocks the space below", () => {
  const legend = { x: 93, y: 269, width: 166, height: 48 };
  const [osaka, kyoto] = placeRouteLabels([
    label(80, 225, 58),
    label(150, 201, 55),
  ], [legend], viewport);

  expect(osaka).toMatchObject({ x: 80, y: 191 });
  expect(kyoto).toMatchObject({ x: 150, y: 167 });
});

it("gives active stops first choice of space ahead of hovered or focused stops", () => {
  const [hovered, focused, active] = placeRouteLabels([
    label(115, 100, 100, 1),
    label(175, 100, 100, 2),
    label(225, 100, 100, 3),
  ], [], viewport);

  expect(active).toMatchObject({ x: 225, y: 134 });
  expect(focused).toMatchObject({ x: 175, y: 66 });
  expect(hovered).toMatchObject({ x: 115, y: 134 });
});

it("tries the open side when the zoom control and edge block vertical placements", () => {
  const zoom = { x: 296, y: 47, width: 30, height: 60 };
  const [placement] = placeRouteLabels([label(270, 21, 100)], [zoom], viewport);

  expect(placement).toMatchObject({ x: 198, y: 21 });
});

it("clamps labels to phone edges and hides an active label if no position fits", () => {
  const [placement] = placeRouteLabels([label(20, 120, 120)], [], { width: 260, height: 245 });
  expect(placement).toMatchObject({ x: 64, y: 154 });

  expect(placeRouteLabels([label(55, 42, 100, 3)], [], { width: 110, height: 84 }))
    .toEqual([undefined]);
});
