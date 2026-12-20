// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TripSnapshot } from "../types";
import TripCalendar from "./TripCalendar";

const date = "2026-12-19";
const snapshot: TripSnapshot = {
  version: 1,
  trip: { id: "trip", name: "Trip", startDate: date, endDate: date },
  activities: [{ id: "museum", date, title: "Museum", placeId: null, durationMinutes: 60 }],
  bookings: [],
  packingItems: [],
  places: [],
  stays: [],
  tasks: [],
  travelLegs: [],
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function activityIndicator() {
  const trigger = screen.getByRole("button", { name: "1 activity: Museum" });
  const popover = document.getElementById(trigger.getAttribute("aria-controls")!)!;
  const matches = popover.matches.bind(popover);
  let open = false;
  // jsdom does not implement native popovers.
  vi.spyOn(popover, "matches").mockImplementation((selector) =>
    selector === ":popover-open" ? open : matches(selector),
  );
  Object.assign(popover, {
    showPopover() { open = true; },
    hidePopover() { open = false; },
  });
  return { trigger, popover };
}

it("keeps the popover inside its dialog and open while its list scrolls", () => {
  vi.useFakeTimers();
  const onSelect = vi.fn();
  render(
    <dialog aria-label="Whole trip calendar">
      <TripCalendar snapshot={snapshot} selectedDate={date} onSelect={onSelect} />
    </dialog>,
  );
  const dialog = screen.getByLabelText<HTMLDialogElement>("Whole trip calendar");
  dialog.open = true;
  const { trigger, popover } = activityIndicator();

  expect(popover.parentElement).toBe(dialog);
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");

  const list = within(popover).getByRole("list", { hidden: true });
  fireEvent.blur(trigger, { relatedTarget: list });
  fireEvent.scroll(list);
  act(() => vi.advanceTimersByTime(200));
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(within(popover).getByText("Museum · 1h"));
  expect(onSelect).not.toHaveBeenCalled();

  const calendarScroll = trigger.closest(".trip-calendar-scroll")!;
  fireEvent.scroll(calendarScroll);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(trigger.closest("button")!);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(date);
});

it.each(["Enter", " "])("supports %j and Escape when the calendar is standalone", (key) => {
  const onSelect = vi.fn();
  render(<TripCalendar snapshot={snapshot} selectedDate={date} onSelect={onSelect} />);
  const { trigger, popover } = activityIndicator();
  expect(popover.parentElement).toBe(document.body);

  act(() => trigger.focus());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  fireEvent.scroll(window);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");

  expect(fireEvent.keyDown(trigger, { key })).toBe(false);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(fireEvent.keyDown(trigger, { key: "Escape" })).toBe(false);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
  expect(onSelect).not.toHaveBeenCalled();
});
