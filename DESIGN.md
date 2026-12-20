# Design direction

## World

The interface draws from a Japanese rail timetable and a well-used field notebook: warm paper, ink-black typography, vermilion decisions, indigo distance markers, and quiet green for ready states. It should feel considered and tactile without becoming a theme park version of Japan.

## Mode

Operate. The first job is to understand what is saved, what is selected, and what can fit into the trip.

## Palette and type

- Canvas: soft paper `#F7F8F3`; primary ink `#273535`; muted ink `#586760`; hairline `#DFE4DC`.
- Vermilion `#B94F3F` marks decisions and active selections. Indigo `#426B80` carries travel. Moss `#58765F` marks ready/packed.
- Use `Lato` for headings, body text, and controls, with `system-ui, sans-serif` as fallbacks. Distinguish headings through size and weight; numbers and times use tabular figures.
- Prefer solid surfaces and 8–12px radii. Shadows are soft and offset; borders remain light.

## Composition

Places and Plan share a map. On desktop, the list sits in a resizable panel to the left of the map. On phones, drag the panel to its collapsed, half or full position. Keep the date visible in Plan and show saved places on demand. Prepare uses one checklist with collapsible groups and a compact packing toolbar.

## Signature interaction

Zooming changes the level of detail without choosing a date. City areas appear in the trip overview. Repeat visits share a pin with a count of the additional visits. Opening the pin shows each visit's number and dates. City and day views number the selected day's stops. Saved places keep their smaller dots. Selecting a numbered stop highlights its row on the same day. Only an explicit edit changes the itinerary.

The location button sits beside the map navigation controls. It requests browser location permission only when clicked, then shows a blue position dot and an accuracy circle. The map follows location updates until the user moves the camera; the dot continues updating, and clicking the button recenters the map. Turning tracking off or leaving the map stops location updates. Location coordinates remain in the browser and are not saved to the trip. Permission and location failures show recovery instructions. Geolocation requires HTTPS or localhost and a browser with location support.

## States

Saved places are paper rows, selected places carry a vermilion check and label, suggested places use a dashed indigo cue, and approximate city markers use a ring plus “city area” text. Empty and loading states explain recovery and never look like missing content.

## Surface contracts

- Places: browse, filter, group, select, and add places quickly while keeping the map visible.
- Plan: show date spine, stays, travel, scheduled items, unallocated selections, and accommodation gaps.
- Prepare: combine tasks and packing with due/packed progress.
