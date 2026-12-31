---
name: Event Zeka
description: Light and dark themes for browsing Belgrade events.
colors:
  primary: "#D5F56B"
  primary-hover: "#C9EB58"
  detail: "#A99BFF"
  background: "#10141F"
  card: "#1B2233"
  raised: "#242D43"
  foreground: "#F4F2EB"
  muted-foreground: "#A8B0C2"
  border: "#34405A"
  input: "#667797"
  category-club: "#A99BFF"
  category-live: "#FF80A1"
  category-culture: "#F6C94C"
  category-event: "#7AD6B0"
typography:
  display:
    fontFamily: '"Space Grotesk", "Event Zeka Cyrillic", sans-serif'
    fontSize: "48px"
    fontWeight: 700
    lineHeight: 1.08
    letterSpacing: "-0.035em"
  section:
    fontFamily: '"Space Grotesk", "Event Zeka Cyrillic", sans-serif'
    fontSize: "23px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  event-title:
    fontFamily: '"Space Grotesk", "Event Zeka Cyrillic", sans-serif'
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  body:
    fontFamily: '"Space Grotesk", "Event Zeka Cyrillic", sans-serif'
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.5
  caption:
    fontFamily: '"Space Grotesk", "Event Zeka Cyrillic", sans-serif'
    fontSize: "13px"
    fontWeight: 400
    lineHeight: "20px"
  label:
    fontFamily: '"Space Grotesk", "Event Zeka Cyrillic", sans-serif'
    fontSize: "13px"
    fontWeight: 500
rounded:
  base: "0.78rem"
  time: "10px"
  compact-control: "11px"
  control: "12px"
  card: "14px"
  panel: "16px"
  month-dialog: "20px"
  pill: "9999px"
spacing:
  tight: "4px"
  related: "8px"
  control-gap: "10px"
  compact: "12px"
  row: "14px"
  panel: "16px"
  gutter: "24px"
  wide-gutter: "32px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.background}"
    rounded: "{rounded.control}"
    padding: "10px 16px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-secondary:
    textColor: "{colors.foreground}"
    rounded: "{rounded.pill}"
    padding: "10px 16px"
  events-search:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.control}"
    padding: "0px 13px"
    height: "48px"
  selected-day:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.background}"
    rounded: "{rounded.control}"
    height: "58px"
  navigation:
    backgroundColor: "{colors.background}"
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.panel}"
    padding: "4px 12px"
    height: "50px"
  event-row:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.card}"
    padding: "14px"
  inline-post:
    backgroundColor: "{colors.background}"
    textColor: "{colors.muted-foreground}"
    typography: "{typography.caption}"
    padding: "12px"
---

# Design System: Event Zeka

## Overview

The public interface uses Space Grotesk and the supplied Belgrade panorama in both light and dark modes. The frontmatter records the original dark palette. Events is compact and organized around choosing a date, narrowing the results, inspecting the original post, and saving an event. Lime marks selection and primary action; lavender supports detail and focus.

Discover keeps its established desktop poster gallery and mobile swipe workflow. Map keeps its existing controls, pins, pan, zoom, and venue rail. Their geometry and interactions remain authoritative while the shared theme and font extend across the public site. This records the implemented application; the earlier standalone HTML proposal is a separate artifact.

**Key Characteristics:**

- Compact navigation, heading, and date strip.
- Dark tonal surfaces with distinct decorative and interactive boundaries.
- Original event imagery and source context.
- Established public browsing, post expansion, and save behavior.

## Colors

The frontmatter is normative. Its identity colors come directly from the approved brief; supplemental surface and boundary colors come from the implementation.

### Primary

Lime `primary` is used for selected dates, primary buttons, active navigation markers, and saved states. Filled lime controls use `background` as their dark foreground. `primary-hover` is the existing primary-button hover state.

### Secondary

Lavender `detail` carries focus, expanded event boundaries, session details, and secondary emphasis. The CSS token `--accent` is the raised dark surface, not lime; use `--primary` for the primary action color.

### Neutral

`background` is the canvas and inset time surface; `card` is the shared control and content surface; `raised` is the focused event-row surface. `foreground` is primary text and `muted-foreground` is supporting copy and placeholders. `border` separates content, while `input` defines stronger interactive edges.

Events retains labelled semantic dots: lavender for club nights, rose for live music, gold for culture, and mint for other events. Existing category badges elsewhere retain their semantic behavior.

**The Boundary Rule.** Keep `input` for Events control boundaries and `border` for decorative grouping; do not collapse the two roles.

## Typography

Space Grotesk is self-hosted in weights 400, 500, 600, and 700. The Event Zeka Cyrillic fallback covers U+0400-04FF. Keep the font files and their licenses in `public/fonts/`; the layout preloads the regular and bold faces.

The frontmatter records the desktop hierarchy. Below 768px the Events heading uses `clamp(31px, 9.6vw, 40px)` and becomes 31px at 350px and below. Section headings become 20px; event titles become 15px and then 14px on the narrowest layout. Search text remains 16px. Time blocks and calendar dates use tabular numerals. Source captions wrap long text without losing their original content.

## Layout

Shared navigation is 46px on mobile and 50px on desktop. The Events heading is 124px on mobile and 150px on desktop; the date strip overlaps its bottom by 16px and 20px respectively. Date buttons are 54px and 58px. The supplied panorama remains behind the heading with its implemented masking and opacity.

Events uses a centered 1240px maximum width, desktop side gutters of 32px, mobile gutters of 16px, and narrow-screen gutters of 12px. Search is 46px on mobile and 48px on desktop. Open now and sorting are always visible, 38px high on phones and 42px on desktop. Venue names are part of the main search; there is no separate venue field.

Category tabs follow the toolbar and remain sticky. Event content has a 244px overview rail and 30px gap above 1100px; below that it uses one column. Event headers are at least 94px high on desktop and 104px on mobile. Time blocks, save actions, and chevrons retain separate space. Mobile bottom navigation clearance includes the safe area.

Preserve Discover's four-column desktop gallery and existing mobile swipe geometry. Preserve Map's current responsive rail, control locations, date controls, attribution, and lower-right zoom. Review captures at 320px, 390px, 768px, and 1440px are evidence of the responsive Events composition, not fixed data or content requirements.

## Elevation & Depth

Public hero and glass panels now use the solid card surface with no shadow or backdrop blur. Tonal layering, borders, and the raised event focus state provide hierarchy. Keep poster overlays and the original local treatments where they serve their existing controls.

The month dialog retains its `0 24px 90px rgb(0 0 0 / .6)` shadow and blurred backdrop. Map pins retain `0 4px 14px #0008`; map zoom controls retain their local shadow. Events heading text uses `0 2px 12px var(--background)` over the panorama. Global keyboard focus is a 2px lavender outline with 3px offset; Events search uses a 2px lavender outline with 2px offset. Existing component-specific primary focus outlines remain intact.

## Shapes

Events controls use the control radius and compact mobile variant. Event rows use the card radius, navigation uses softly rounded panels, and time blocks use smaller inset corners. Shared secondary actions retain pill shapes. Discover, map markers, calendar dialogs, and existing source-post controls retain their own established shapes rather than being normalized into Events cards.

## Components

### Navigation and controls

The desktop navigation centers its public links inside the compact outlined panel and uses a lime active underline. Mobile retains the compact brand/profile header and fixed bottom navigation. Selected mobile links use lime with a small marker. Development-only Next.js indicators visible in review captures are not product components.

Search uses the full width on phones with a compact pair of controls underneath. On wide screens all three controls share a row. The preserved search helper matches event titles, artist names, and venue aliases; it auto-applies after a 300ms debounce. The existing placeholder also mentions genre, without adding a new search field. Preserve the shared date, category, search, Open now, and sorting URL behavior.

### Events sorting and rows

The four sort values are `time`, `popularity`, `venue`, and `distance`. Venue sorting uses an alphabetical result section. The complete matching set is sorted stably with `sr-Latn` comparison before virtualization; sort order must not depend on which rows are currently rendered.

Rows preserve their time block, title, linked venue, category dot, session and event metadata, Save button, and expand control. Expanded rows use a lavender boundary. Category labels and accessible states supplement color. Open now indicates venue operating hours and never confirms that a programme has begun.

### Original post and Save

Keep the existing inline Instagram accordion, original image/caption fetching, loading and failure states, caption expansion, source link, Escape behavior, focus return, and scroll anchoring. The row and chevron close the inline view without an overlaid X. Tapping the poster opens a dialog that keeps the full image, title, venue, date, close and save controls in the viewport. Instagram and Yandex Go sit together when their destinations are available. A long caption expands in a separate scrolling region. Image and caption are side by side on desktop and stacked on mobile. Save remains a separate action; keep the existing guest-local persistence and sign-in synchronization behavior.

### Appearance

Device preference sets the initial theme. A profile control also supports fixed light, fixed dark and a local-time schedule. Light mode uses warm paper `#F5F5EF`, ivory surfaces `#FFFEFB`, ink `#1F2D31`, forest green `#34643E` and muted plum `#61518B`. Reserve saturated lime for dark surfaces. Maintain readable text over photography in both modes. Use the shared palette variables so icons, controls, route strokes and map markers respond to preference changes.

### Profiles and planner

A venue profile leads with its name, photo, follow and share actions. The gallery shows one tile per post. The programme retains every date and the information view groups address and hours. Personal profiles separate saved events, followed venues and people. Let members share each list independently. Keep interests in a secondary disclosure.

Planer groups saved events by date. Raspored and Ruta share the same day's selection. In Ruta, the first stop control shows the current choice and lets the user return to automatic ordering. Keep route order, the map and the directions link in sync. Kreni opens the active checklist in the same space, with one next destination, directions, a taxi shortcut and a voluntary check-in. Show the team only when it has a shared check-in.

### Discover and Map

Apply the shared palette and font while preserving Discover's poster actions, swipe/save/skip/undo and post viewing, and existing motion preferences. Preserve Map's date and Open now filters, location controls, venue pins, popups, pan, zoom, directions, links to venues and direct post viewing. Discover resets at Belgrade midnight. The current day applies opening hours automatically. Do not import the old HTML proposal's snapshot dates or demo storage namespace into application contracts.

### Mobile outing refinements

Expanded Events retain a complete uncropped poster ten pixels narrower than its available slot, with proportional height. Factual venue hours sit on the upper dark fade; caption, compact approximate travel times and source and taxi actions continue over the lower poster fade. Collapsed cards use the solid card surface and retain their time/type hierarchy. Poster images load on expansion. Desktop original-post columns remain intact.

Mobile Discover contains the full original poster while retaining its header and Like/Skip controls within the viewport. Metadata and actions overlay the lower fade. The central Gde dalje compass rises above the bottom bar in a 48px lime circle with space for its full Serbian, English or Russian label. Yandex uses its 32px square Go asset inside a transparent 44px target, without a text wordmark. Motion respects reduced-motion and pauses in background tabs.

Gde dalje uses one compact viewport on phones: venue facts, programme/genre provenance, a flexible compass or map, approximate travel times and the primary controls remain visible together. Opening a route replaces the compass area; it does not append a map below the page. Recent venue context and performer estimates are labeled explicitly. Loading, missing research and network failures have separate compact states, and primary navigation remains usable during lookup.

The compass is on by default with no separate enable action below its needle. Detailed event information sits at the left and change-place at the right of one row. A route click immediately starts the basemap and endpoints while the real street line loads independently. The main map streams actual streets before events and keeps weekly count loading inside the individual counters; unknown counts never appear as zero.

## Do's and Don'ts

### Do:

- **Do** use the approved palette, self-hosted fonts, and supplied panorama.
- **Do** preserve the compact Events dimensions and compact single-row filter pair.
- **Do** sort the complete result set before virtualization, including venue-name sorting.
- **Do** preserve original post context, time uncertainty, Save, and account synchronization.
- **Do** preserve Discover and Map interactions when changing their theme.

### Don't:

- **Don't** add the prototype's separate venue filter to the implemented Events toolbar.
- **Don't** substitute `--accent` for the lime `--primary` token.
- **Don't** equate venue hours or Open now with a confirmed event start.
- **Don't** treat development indicators or review snapshot dates as product requirements.
- **Don't** replace authentication, data, ingestion, or moderation behavior during visual work.
