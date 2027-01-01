# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People looking for events in Belgrade browse by date, category, text, place, or map location and keep events for later. A small admin workflow manages event ingestion and moderation. No narrower audience persona is established.

## Product Purpose

Event Zeka is a Belgrade events aggregator. Its public calendar connects events to venue activity and original Instagram sources so visitors can find an event, inspect its details, and save it.

## Operating Context

Public routes include Events and calendar browsing, Discover, Map, Saved, the guest/account profile, venue directory, venue details, event details, and the public installation guide at /install. Events offers date, text, category, Open now, and sorting controls. Discover retains its poster gallery and mobile swipe workflow. Map retains venue pins, date filtering, pan, zoom, and location controls. The /you page links to the installation guide for guests and signed-in visitors, including when authentication is unconfigured.

Guests save locally. The existing sign-in and library flow synchronizes guest choices with the user's account. Authentication and account behavior remain part of the existing application rather than the earlier standalone HTML proposal.

## Capabilities and Constraints

- Preserve the existing Convex APIs and data model, Clerk authentication, OpenAI extraction, and Apify Instagram scraping unless the user explicitly requests a migration.
- Preserve ingestion and moderation semantics: genuine, unique, source-supported events can be approved automatically; extraction confidence alone does not block approval. Exclude non-events and duplicates, retain actual calendar dates, and resolve source contradictions without inventing facts.
- Keep duplicate merging conservative and operator outcomes explicit.
- Preserve original Instagram image/caption/source context and the existing expandable post and Save behavior.
- Appearance follows the device by default. Only Profile settings offers a theme choice, alongside the city (Belgrade by default), language, interests and /privacy. Light, dark and daylight hours from 07:00 to 19:00 in device time are available. Members can edit their private avatar and bio, username and visibility there.
- Planer can resume an outing on this device. Team check-ins are voluntary, visible only through an edit invitation, and expire three hours after the latest manual check-in. The team sees no device coordinates.
- Discover switches to the next selection at midnight in Europe/Belgrade. Today's view applies opening hours automatically. Other dates show the selected day's programme. The calendar and map retain their overnight schedule.
- New profiles are private. A member can opt into sharing their exact username with another member via a link. No directory or prefix search is available. Venue follows and upcoming personal saves each require separate sharing consent. A hidden profile shares neither list.
- The walking planner accepts a preferred first stop, can return to automatic ordering and keeps the remaining stops aligned with the selected order and timed programme.
- Open now describes venue operating hours; it does not establish that an event has started. Preserve uncertainty and inferred-time labels.
- Events sorting covers time, popularity, venue name and distance. Sort the complete matching set stably before virtualization, using Serbian Latin comparison.
- Events and Discover also offer nearest-first sorting using the shared fresh GPS fix. The public app requests location on entry and remembers only the permission preference; coordinates remain in memory. Browser grants resume automatically, denial is not repeatedly prompted, and returning from the background starts a fresh watch. Approximate walking/driving times render immediately; real street routing loads on demand.
- Gde dalje confirms the nearest current venue with Da/Ne, then offers similar or different vibes using the existing genre agent's stored evidence. One relevant programme supplies the genres; separate acts at different times are not merged into a fictional lineup. A shared canonical genre guide serves the classification, performer estimate and research agents, while recommendations distinguish same, close, contrasting, mixed and unknown styles. Unknown is not a musical contrast. A clearly labeled recent-programme context may describe the confirmed source venue when at least three recent dates provide sufficient evidence; destination matches still require an announced current programme and confirmed opening hours through arrival. Genre context loads only for the confirmed venue and does not run paid AI from a visitor tap. The compact mobile flow retains its header, controls and compass/map in one viewport. Yandex Go receives only destination coordinates; no sponsor message is shown.
- The compass listens automatically and retains its permission preference. Browsers requiring user activation request the first sensor grant from an existing venue/vibe choice. Source details and change-place actions share a row; the raised central tab retains its complete localized label.
- Collapsed Events rows use solid card surfaces. Poster images load when a row opens and preserve their full ratio with a ten-pixel width inset. Tapping a poster opens a viewport-sized dialog with the uncropped poster, linked venue, date and expandable original caption. Direct event URLs remain available for shared links. The inline accordion closes through its row/chevron or Escape. Decorative poster colors remain subordinate to factual text. Poster variants share bounded original bytes only after every request checks current public eligibility. Map streets appear before event data, and slow weekly counts do not block selected-day pins.
- EventZeka App uses a nonmodal installation-guide prompt after ten visible seconds on eligible public browsing routes and a browsing interaction, at most once per Europe/Belgrade calendar day. Record the day when shown, keep dismissal local, and require a fresh document on the next day. The prompt shows a bottom countdown bar and closes after ten seconds. The CTA opens /install#install-guide-title at the instructions heading, with manual iPhone, Android, and computer instructions; it does not trigger native installation or add offline/push capabilities. The app storage namespace is separate from the earlier standalone proposal.
- Release handoff requires `npm run qa:release` and `git diff --check`; build failures are release blockers. Never commit secrets or revert unrelated work.

## Brand Commitments

The existing Event Zeka name and supplied Belgrade panorama are binding assets. The user approved the Space Grotesk identity and six-color dark palette recorded in DESIGN.md. Extend that approved system across public pages while preserving established Discover and Map interactions.

## Evidence on Hand

- `INSTRUCTIONS.md` records product intent, service boundaries, ingestion contracts, and release requirements.
- The implemented Next.js application, public route components, and existing Convex data flow are the product evidence.
- `.impeccable/review/` contains the current responsive Events, Discover, and Map review captures. Development-only browser indicators in captures are not product UI.
- Self-hosted Space Grotesk and Cyrillic fallback files, with their licenses, are in `public/fonts/`; the supplied panorama is in `public/images/`.
- The earlier HTML proposal is a separate review artifact. Its fixed snapshot dates and demo storage namespace are not production contracts.

## Product Principles

- Keep events connected to their actual source and date.
- Preserve honest distinctions between event times, venue hours, and inferred details.
- Make browsing, inspection, and saving work across the existing public routes.
- Keep established account, ingestion, moderation, and service behavior intact during visual changes.
- Base claims and content on existing evidence; do not invent audiences, events, or proof.
