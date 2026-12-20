# Pit Table design review (2026-12-20)

## desktop_01_lobby.png

### Reviewer A

[high] The fixed bottom tab bar overlaps and intercepts clicks for the 'Choose deck' button on mobile - add `padding-bottom: 60px` to the main content container or use a CSS media query to adjust layout when `#mobile-tabs` is visible. [high]
[medium] Inconsistent button styling in table cards where "Spectate" uses an outline style while others use solid gradients - standardize all action buttons with consistent background, border, and text color treatment. [medium]
[low] Player avatar labels (A, D, O, C, J, P) are positioned inconsistently relative to their circles across different table cards - apply uniform `margin-top` or absolute positioning for label alignment. [low]
[medium] The "Create Game" button lacks visual hierarchy differentiation from other action buttons despite being a primary action - increase size, change color intensity, or add elevation/shadow to establish prominence. [medium]
[low] Status indicators (viewers, players, time) have inconsistent spacing and alignment across table cards - use consistent flexbox/grid layout with uniform gap values for all metadata elements. [low]
[high] The "Set name" button in the top-right corner has insufficient contrast against the dark background making it hard to see - increase text color brightness or add background/border for better visibility. VERDICT: fix first

### Reviewer B

[high] The fixed bottom tab bar `#mobile-tabs` overlaps and intercepts clicks for the 'Choose deck' button on the digital table - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the main content container or use a `z-index` fix if the overlap is unintended.
[medium] The "Set name" tap target in the top right corner appears visually smaller than 44x44px - increase the padding on the button element to ensure it meets the minimum touch target size.
[medium] The filter dropdowns ("Preset", "All Formats") are placed horizontally and will likely wrap or overflow awkwardly on narrow mobile screens - change the layout to a single column with `width: 100%` under a specific media query for screens < 768px.
[low] The table cards use a fixed 4-column grid which will compress content illegibly if not explicitly stacked - apply `grid-template-columns: 1fr` to the card container on mobile viewports.
[low] The "Create Game" and "Find Match" buttons are grouped tightly and may be difficult to tap accurately with a thumb - increase the vertical margin or padding between these primary action buttons.
VERDICT: fix first

## desktop_01b_lobby_full.png

### Reviewer A

[high] Fixed bottom tab bar `#mobile-tabs` intercepts clicks on the 'Choose deck' button on mobile - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the digital table container.
[medium] The link icon button in the filter toolbar is visually smaller than adjacent buttons - set explicit `width: 44px; height: 44px` and center the SVG icon.
[medium] Table card action buttons have inconsistent styling (filled vs outlined) without clear visual hierarchy - apply consistent `.btn-primary` class to all 'Join' buttons and use a distinct secondary style for 'Spectate'.
[low] The delete icons in table cards are clipped by the card boundary on smaller desktop widths - add `padding-right: 8px` to the card header container or adjust icon absolute positioning.
[low] The status indicators (tables/playing/online) have low contrast against the dark background - increase text color opacity to `rgba(255, 255, 255, 0.9)` and add subtle icons.
VERDICT: fix first

### Reviewer B

[high] Fixed bottom tab bar `#mobile-tabs` intercepts clicks on the "Choose deck" button on mobile - add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the digital table container or hide tabs when in game view.
[medium] The link icon button next to "Find Match" is too small for touch interaction - set `min-width` and `min-height` to at least 44px on the button element.
[medium] The filter dropdowns (Preset, All Formats) are positioned outside the natural thumb zone for mobile users - move them into a collapsible bottom sheet or sticky header on viewports `< 768px`.
[low] The "Set name" text in the top right corner has a small tap target area - increase padding around the text to ensure a 44x44px touchable region.
[medium] Table cards have inconsistent heights when player counts differ, causing uneven grid alignment - apply `min-height` to the table card container or use flexbox with `flex-grow: 1` for content areas.
[low] The "OPEN SEAT" text and icon are vertically centered but could be misaligned if player avatars wrap - add `align-items: center` to the parent container of the seat status area.

VERDICT: fix first

## desktop_02_create.png

### Reviewer A

[high] The modal overlay is missing a semi-transparent dark backdrop (`background: rgba(0,0,0,0.5)`), leaving background elements fully legible and breaking visual focus.
[medium] The "Save" button inside the modal has inconsistent padding compared to the action buttons on the table cards below it - add `padding: 12px 24px` to match standard button sizing.
[medium] The close (×) icon in the top-right of the modal is too small and lacks sufficient touch target area - increase to `min-width: 44px; min-height: 44px` with appropriate padding.
[low] The "Your name" input field has excessive vertical spacing between it and the "Save" button below - reduce margin-bottom to `16px` for tighter visual grouping.
[medium] The table cards in the background have inconsistent border radii compared to the modal (cards appear sharper) - standardize to `border-radius: 8px` across all container elements.
[high] On mobile viewport, the fixed bottom tab bar (#mobile-tabs) overlaps the "Choose deck" button making it unclickable - add `padding-bottom: 60px` to the main content area or adjust z-index stacking context.

VERDICT: fix first

### Reviewer B

[high] Fixed bottom tab bar `#mobile-tabs` intercepts clicks on the "Choose deck" button at 390x844 - add `padding-bottom: calc(env(safe-area-inset-bottom) + var(--tabbar-height))` to the main scroll container or use `scroll-margin-bottom` on the target element.
[high] Modal close button `.modal-close` is ~24px, below the 44px minimum tap-target size - increase hit area with `padding: 10px; margin: -10px;` or set explicit `min-width/min-height: 44px`.
[medium] "Save" button in the modal is only ~32px tall, failing the 44px touch target requirement - add `min-height: 44px` and `padding: 12px 24px` to ensure adequate tap area.
[medium] Filter dropdowns ("Preset", "All Formats") are crammed into a single row on desktop 1440px, risking text truncation or overflow at smaller breakpoints - wrap in a flex container with `gap: 8px` and allow `flex-wrap: wrap` below 1200px.
[low] Table card action buttons ("Join", "Spectate") sit low in the viewport on desktop, outside natural thumb reach if used on tablets - add `margin-top: auto` to the button container and ensure cards use `display: flex; flex-direction: column;` with consistent footer alignment.
[low] The "Create Game" and "Find Match" buttons lack sufficient vertical padding, appearing visually compressed compared to the 44px standard - enforce `min-height: 44px` and `align-items: center` on the button flex container.

VERDICT: fix first

## desktop_03_digital_empty.png

### Reviewer A

[high] Fixed bottom tab bar `#mobile-tabs` overlaps and intercepts clicks on the "Choose deck" button at mobile widths - add `padding-bottom: 60px` to the main content container or adjust z-index/pointer-events on the modal overlay.
[medium] The "Close" button in the center modal has low contrast against the dark background - change CSS `color` to `#ffffff` and increase `background-color` opacity or use a solid brand color.
[medium] The hexagonal dice elements are not vertically aligned with their labels "Cam" and "Digi" - apply `display: flex; flex-direction: column; align-items: center; gap: 8px;` to the container of each die/label pair.
[low] The top navigation bar items are cramped with inconsistent horizontal spacing - set `justify-content: space-between` on the nav container and ensure uniform `padding: 0 16px` for all child links.
[low] The right-side panel text is clipped or has insufficient contrast against the dark theme - increase `line-height` to 1.5 and set text color to `rgba(255,255,255,0.9)` for better readability.
[medium] The "Choose deck" button at the bottom center is visually disconnected from the main table area - add a subtle `box-shadow` or border to separate it from the background and align it with the central axis of the modal.
VERDICT: fix first

### Reviewer B

[high] The "Close" button in the modal is vertically misaligned (shifted right of center) and has a tap target height < 44px - apply `display: flex; align-items: center; justify-content: center; min-height: 44px;` to `.modal-btn`.
[high] The "Choose deck" button at the bottom is obscured by the fixed navigation bar on mobile viewports - add `margin-bottom: calc(var(--tab-bar-height) + 16px)` to the main content container.
[medium] The top header bar elements are vertically cramped with tap targets likely under 44px height - increase `.header-item` padding to `12px 0` and set `min-height: 44px`.
[medium] The right sidebar text is too close to the screen edge, risking cut-off on smaller desktop windows or mobile - apply `padding-right: clamp(16px, 4vw, 32px)` to the `.sidebar` container.
[low] The bottom toolbar icons are spaced tightly, increasing the risk of mis-taps between adjacent actions - add `gap: 12px` to the `.toolbar` flex container and ensure each icon wrapper is at least 44x44px.
VERDICT: fix first

## desktop_04_deck_modal.png

### Reviewer A

[high] The modal's close '×' icon has insufficient contrast against the dark header background and is too small for a reliable touch target - increase font-size to 20px, add padding: 8px, and set color to var(--text-secondary) or #aaa.
[medium] The 'Load deck' and 'Cancel' buttons at the bottom of the modal have inconsistent visual weight despite being distinct actions - apply a secondary/outline style to 'Cancel' (transparent background, border: 1px solid) to establish clear hierarchy against the primary 'Load deck' button.
[high] On mobile viewports, the fixed #mobile-tabs bar overlaps the main content area's bottom controls (like 'Choose deck') - add padding-bottom: 60px (or height of tab bar) to the main layout container or body when the modal is closed.
[medium] The active state of the tabs ('Official precons', etc.) relies solely on a thin underline and slight color shift, which is weak against the dark background - increase the border-bottom-width to 2px and use a high-contrast accent color like var(--primary).
[low] The 'Blitz Deck' tag inside the deck list item has low contrast (grey text on dark grey) making it hard to read - change the badge background to rgba(255,255,255,0.1) and text color to #fff or var(--text-primary).
[medium] The 'Choose hero' button in the left sidebar is clipped/positioned awkwardly at the bottom edge of its container - adjust margin-bottom to 16px and ensure the parent container has sufficient height or overflow: visible.
VERDICT: fix first

### Reviewer B

[high] Fixed bottom tab bar (#mobile-tabs) overlaps and intercepts clicks for the 'Choose deck' button on mobile - add `padding-bottom: 64px` to the main container or use `z-index` and `pointer-events` management to prevent overlap.
[medium] Modal close button (top-right of dialog) has a tap target smaller than 44x44px - increase padding or add a pseudo-element with `min-width: 44px; min-height: 44px`.
[medium] Tab labels ("Official precons", "Paste a list", "My decks") are cramped and may wrap on narrow screens - add `white-space: nowrap` and ensure horizontal scroll or reduce font-size/padding for mobile.
[low] Deck list item text ("Rhinar Blitz Deck") and metadata (date, badge) may overlap or truncate on small widths - use flexbox with `min-width: 0` and `text-overflow: ellipsis` to handle overflow gracefully.
[medium] "Load deck" and "Cancel" buttons at bottom of modal are close together and may be hard to tap distinctly - add `margin-right: 8px` or increase gap between them for better thumb separation.
[low] Search input placeholder text ("Card lookup...") is cut off on the right side in the sidebar - ensure input has `width: 100%` and box-sizing is set correctly to prevent clipping.

VERDICT: fix first

## desktop_05_digital_hand.png

### Reviewer A

[high] The `#mobile-tabs` navigation bar overlaps and blocks interaction with the 'Choose deck' button at the bottom of the screen - add `padding-bottom: 60px` to the main container or adjust `bottom` positioning for interactive elements.
[medium] The action buttons ('Draw', 'Shuffle', etc.) have inconsistent horizontal spacing and uneven alignment relative to the card grid below - apply `gap: 12px` with `display: flex` and `justify-content: center`.
[high] The 'Loaded Rhinar Blitz Deck' notification toast overlaps the graveyard zone label, reducing readability - position it with `bottom: 80px` or add `z-index` layering with proper offset.
[medium] The life total controls (+5, +1, -1, -5) have inconsistent button sizing and touch target areas - standardize to `min-width: 44px; min-height: 44px` for accessibility compliance.
[low] The 'Connecting...' status text has poor contrast against the dark background making it difficult to read - increase opacity to `rgba(255,255,255,0.9)` or add text-shadow.
[medium] The combat chain zone labels ('ARENA', 'GRAVEYARD') are partially obscured by card elements and lack sufficient visual separation - add `margin: 8px` between zones and increase label font-weight to 600.
VERDICT: fix first

### Reviewer B

[high] The fixed bottom tab bar `#mobile-tabs` overlaps and intercepts clicks for the 'Choose deck' button on mobile viewports - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the main table container or adjust z-index/positioning.
[medium] The action buttons row (Draw, Shuffle, etc.) is positioned below the fold on 390x844 screens, requiring scrolling during gameplay - change layout to `display: flex; flex-direction: column-reverse` or use a sticky bottom sheet for these controls.
[high] The right sidebar containing chat and logs occupies fixed desktop space that should be collapsible or hidden on smaller screens to prevent the main game board from being compressed - apply `@media (max-width: 1024px) { .sidebar { display: none; } }`.
[medium] The top navigation bar elements (Invite, Leave, Life counters) are cramped and risk having tap targets under 44px on mobile devices due to horizontal squeezing - set `min-height: 44px` and `min-width: 44px` on all interactive icons and buttons in the header.
[medium] The "Loaded Rhinar Blitz Deck" toast notification is centered over the 'ARENA' drop zone, potentially obscuring card placement targets - adjust the toast container to `bottom: 80px; top: auto;` to clear the central play area.
[low] The card lookup input placeholder text is truncated on the desktop sidebar view - shorten the placeholder string or allow the input field to `width: 100%` within its container.
VERDICT: fix first

## desktop_06_card_menu.png

### Reviewer A

[high] The context menu overlaps and obscures the cards in the hand area at the bottom-left - apply a higher z-index to the hand container or reposition the menu trigger.
[medium] The 'Deck...' text label is clipped on the right side in the top action bar - add `white-space: nowrap` or increase the button's min-width.
[medium] The 'Choose hero' button uses a high-saturation purple that clashes with the dark theme and other controls - change background-color to match the primary accent color palette.
[low] The bottom control bar items are vertically misaligned with inconsistent spacing between groups - apply `align-items: center` and uniform gap to the flex container.
VERDICT: fix first

### Reviewer B

[high] The context menu overlaps the hand cards in the bottom-left quadrant, blocking interaction with those cards - anchor the menu to the right of the trigger card or implement a swipe-to-dismiss gesture for the underlying layer.
[medium] The top action bar buttons (e.g., "Draw", "Shuffle") appear to have a height under 44px, making them difficult to tap accurately - increase button padding to `min-height: 44px` and add vertical margin.
[medium] The bottom toolbar controls are clustered in the right corner, leaving the left side empty and forcing awkward thumb reaches for right-handed users - implement a split layout or move primary actions ("Choose hero", "Restart") to a centered bottom sheet.
[low] The text "Pitch watch: off — set your pitch spot" is truncated with an ellipsis and likely wraps poorly on smaller screens - use `white-space: nowrap` with a tooltip for the full text, or shorten the label to "Pitch watch: off".
[medium] The "Tap anywhere to turn on sound" toast notification floats over the bottom controls without a clear dismiss action - add a close icon (`×`) inside the toast and limit its display duration to 3 seconds.
[high] The context menu items ("To arena", "Pitch", etc.) are stacked vertically with tight spacing, risking accidental taps on adjacent zones - increase the vertical padding of list items to ensure a total tap target height of at least 48px.
VERDICT: fix first

## desktop_07_digital_opponent.png

### Reviewer A

[high] The "Rolling for first player" modal overlay lacks a semi-transparent backdrop mask, causing the background game state to remain fully visible and distracting; add `background: rgba(0,0,0,0.5)` to the modal wrapper.
[medium] The "Close" button inside the modal is undersized with weak visual hierarchy, making it hard to dismiss; increase padding to at least 12px vertical/24px horizontal and apply a distinct background color or border.
[high] On mobile viewports, the fixed bottom tab bar overlaps the primary action area; add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the main game container to prevent interception.
[medium] The top navigation bar elements are vertically misaligned with inconsistent spacing between the logo and status indicators; enforce a uniform flex alignment with `align-items: center` and consistent gap values.
[low] The card thumbnails in the opponent's zone exhibit inconsistent vertical spacing and clipping at the bottom edge; standardize grid gaps to 8px and ensure container height accommodates full card aspect ratios.
[medium] The contrast ratio of the secondary text labels in the top bar against the dark background is too low for readability; increase text opacity to 0.9 or lighten the font color to `#E2E8F0`.
VERDICT: fix first

### Reviewer B

[high] Fixed bottom tab bar `#mobile-tabs` intercepts clicks on the 'Choose deck' button on mobile viewports - add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the main game container or conditionally hide tabs during modal states.
[medium] "Close" button in the center modal is below the 44px minimum tap target height - apply `min-height: 44px; min-width: 44px;` and increase vertical padding to ensure touchability.
[medium] Top navigation bar items are vertically cramped and likely under 44px tap targets for mobile use - set `line-height: 44px` or explicit `height: 44px` on top nav links and buttons.
[low] Right sidebar "Log" text and list items appear to have insufficient vertical spacing for touch interaction - add `padding: 12px 0` to list items to expand the tap area beyond the text bounds.
[low] Bottom action bar icons are spaced closely together, increasing the risk of mis-taps on narrow screens - apply `gap: 8px` or margin to adjacent icon buttons to separate their touch targets.
VERDICT: fix first

## desktop_08_webcam_room.png

### Reviewer A

[high] The fixed bottom tab bar `#mobile-tabs` overlaps and intercepts clicks for the 'Choose deck' button on mobile viewports - add `padding-bottom: 64px;` to the main table container or adjust `z-index` and pointer-events.
[medium] The primary action button in the modal lacks sufficient visual weight and contrast against the dark background - apply a solid brand color background with white text instead of the current subtle styling.
[low] The secondary toolbar at the bottom has inconsistent icon spacing and alignment relative to the text labels - enforce a uniform `gap: 12px;` and `align-items: center;` on the flex container.
[medium] The 'Close' button in the modal is too small for comfortable touch interaction on mobile devices - increase the hit area to at least `44x44px` using padding or min-height/width properties.
[low] The text contrast in the bottom toolbar and right sidebar is too low against the dark background, reducing readability - increase the text color opacity to at least 87% or use a lighter gray hex value.
VERDICT: fix first

### Reviewer B

[high] Fixed bottom tab bar `#mobile-tabs` intercepts clicks on the 'Choose deck' button - add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the main table container or hide tabs when modal is active.
[medium] "Close" button in the central modal has a tap target height under 44px - apply `min-height: 44px` and `min-width: 44px` with flex centering to `.modal-close-btn`.
[high] Bottom toolbar icons are spaced too tightly and likely fall below the 44px minimum touch target size - increase icon button padding to ensure `min-width: 44px` and `min-height: 44px` hit areas.
[medium] Right sidebar text "Click a card..." is cramped, poorly aligned, and risks wrapping on smaller viewports - set explicit `width: 280px` and `line-height: 1.5` for the sidebar container.
[high] Top navigation bar items are vertically compressed and touch targets are too small for mobile use - enforce `min-height: 44px` on all header interactive elements and increase vertical padding.
[medium] Bottom toolbar action buttons ("Pass turn", "Concede") are positioned in the extreme bottom-right thumb dead zone - move primary game actions to a sticky, centered bottom action bar within the natural thumb reach area.

VERDICT: fix first

## desktop_08b_webcam_full.png

### Reviewer A

[high] The fixed bottom tab bar (#mobile-tabs) overlaps and intercepts clicks for the 'Choose deck' button on mobile viewports - add `padding-bottom: calc(var(--tab-bar-height) + 1rem)` to the main table container or use a media query to adjust z-index/positioning.
[medium] The "Close" button in the modal has insufficient padding and low contrast against the dark background - apply `padding: 0.75rem 1.5rem` and increase font-weight or border visibility.
[low] The hexagonal dice icons for Host and Guest have inconsistent vertical alignment with their labels - use flexbox with `align-items: center` and consistent `gap` spacing between icon and text.
[medium] The top navigation bar items are cramped with uneven horizontal spacing - apply `justify-content: space-between` or consistent `gap: 1rem` to the nav container.
[low] The green player avatar in the top-left corner is clipped by the viewport edge - add `margin: 0.5rem` or adjust parent container overflow/padding.
[medium] The bottom toolbar buttons have inconsistent sizing and spacing, making them hard to distinguish - standardize button dimensions with `min-width: 44px; min-height: 44px` and consistent `gap`.
VERDICT: fix first

### Reviewer B

[high] The fixed bottom tab bar `#mobile-tabs` overlaps and intercepts clicks for the 'Choose deck' button on mobile viewports - add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the main table container or use a media query to hide/relocate `#mobile-tabs` during active gameplay.
[high] The "Close" button in the central modal has a tap target height of ~32px which is below the 44px minimum accessibility standard - increase vertical padding to ensure `min-height: 44px`.
[medium] The bottom toolbar contains multiple icon buttons that appear to be under 44x44px and are spaced too closely for thumb interaction - wrap icons in larger touch targets with `padding: 12px` and use flexbox gap.
[medium] The right sidebar containing the log and chat is fixed-width on desktop, wasting significant horizontal space and potentially pushing controls off-screen on smaller laptops - change to a collapsible drawer or percentage-based width.
[low] The top navigation bar items are cramped with minimal vertical padding, making them difficult to tap accurately - increase `line-height` or add vertical padding to nav links to meet the 44px touch target requirement.
[low] The "Rolling for first player" modal hexagons and text are centrally aligned but lack sufficient bottom margin before the close button, risking accidental taps on background elements - add `margin-bottom: 24px` to the result container.
VERDICT: fix first

## phone_01_lobby.png

### Reviewer A

[high] The fixed bottom tab bar (#mobile-tabs) overlaps and intercepts clicks for the 'Join' / 'Choose deck' buttons at the bottom of the screen - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the main content container.
[medium] The link icon button below the primary actions is missing a text label, breaking consistency with the other buttons - add descriptive text (e.g., "Copy Link") or replace it with an inline action.
[medium] The delete icon in the table card overlaps the player avatar and lacks sufficient contrast against the background - move it to the top-right corner of the card and increase its size/contrast for better visibility.
[low] The 'All Languages' text is very close to the dropdown chevron, risking clipping on smaller screens - add `padding-right` to the select element or reduce the font-size slightly.
[low] The stats row (tables, playing, online) uses inconsistent icon colors and spacing - align icons vertically with text baselines and use a consistent color palette for all stat icons.
VERDICT: fix first

### Reviewer B

[high] The link icon button lacks a text label and sits isolated below "Create Game", making its function ambiguous; add `aria-label="Copy Link"` and consider merging it into an icon-only variant of the primary buttons to reduce vertical clutter.
[medium] The "Join" button at the bottom of the table card is positioned in the thumb-unfriendly bottom zone and risks being obscured by the fixed tab bar; apply `margin-bottom: 80px` to the card container or move the action to a sticky footer within the card.
[medium] The trash icon on the "D" avatar overlaps the player's visual space and is too small for reliable touch targeting; increase tap target to at least 44x44px with `padding: 12px` and ensure it doesn't overlap the avatar graphic.
[low] The filter dropdowns ("All Tables", "All Languages") use full-width rows that consume excessive vertical space on mobile, pushing content off-screen; convert to a horizontal scrolling chip list or a single "Filters" button opening a modal.
[medium] The "Set name" control is located in the top-left corner, which is the hardest area to reach with one hand; move it to a profile icon in the bottom navigation bar or a hamburger menu.
[high] The fixed `#mobile-tabs` element creates a z-index or layout collision that intercepts clicks on primary actions like "Choose deck" and "Join"; add `padding-bottom: calc(var(--tab-height) + 16px)` to the main content wrapper to prevent overlap.
VERDICT: fix first

## phone_01b_lobby_full.png

### Reviewer A

[high] The fixed bottom tab bar overlaps and intercepts clicks for the 'Choose deck' button; add `padding-bottom: 80px` to the main content container or `margin-bottom` to the button.
[medium] The link icon button below '+ Create Game' is disproportionately wide compared to its visual weight; set explicit width or use a grid layout to match adjacent elements.
[medium] The 'Spectate' button on the 'Concurrent Table' card uses a dark style while others use bright purple, breaking visual consistency for primary actions; apply the same gradient background class.
[low] The delete icon in the top-right of table cards has low contrast against the dark background; increase opacity or change color to `#ff4d4f` for better visibility.
[low] The 'Owner' avatar label is vertically misaligned with the 'OPEN SEAT' text in the same row; use flexbox `align-items: center` on the seat container.
[low] The status bar icons (tables, playing, online) have inconsistent spacing between icon and text; apply a uniform `gap: 8px` to the status container.

VERDICT: fix first

### Reviewer B

[high] The link icon button below '+ Create Game' is too short vertically and lacks a label - increase height to 44px and add `aria-label="Copy Link"`.
[medium] The trash icon buttons in the top-right of each table card are cramped against the edge and likely under 44px - add padding to reach 44x44px tap targets.
[medium] The 'Set name' button in the top-left header has a small vertical height - increase padding to ensure a minimum 44px touch target.
[low] The table cards consume excessive vertical space on mobile, pushing content far down - reduce avatar sizes and internal card padding for viewports < 768px.
[high] The fixed bottom tab bar covers the 'Choose deck' button on the digital table view - add `padding-bottom: env(safe-area-inset-bottom) + 60px` to the main container or adjust z-index.

VERDICT: fix first

## phone_02_create.png

### Reviewer A

[high] The fixed bottom tab bar overlaps and intercepts clicks for the 'Choose deck' button - add `padding-bottom: 64px` to the main content container or use a spacer element above the footer.
[medium] The "Save" button is left-aligned within the modal, creating awkward negative space on the right - apply `width: 100%` or `margin: 0 auto` with `display: block` to center it.
[medium] The close 'x' icon in the modal header has a low-contrast dark background against the title area - change the icon color to `#fff` and increase the touch target size to at least `44x44px`.
[low] The "Set name" placeholder text in the top bar is too dim and hard to read against the dark background - increase the text opacity or use a lighter gray like `#9ca3af`.
[low] The modal input field lacks sufficient vertical padding, making the touch target feel small - add `padding: 12px 16px` to the input element.
VERDICT: fix first

### Reviewer B

[high] The modal close 'x' button is undersized (~24px) and positioned in the top-right corner, making it difficult to tap with a thumb - increase padding to ensure a 44x44px touch target.
[medium] The 'Save' button is left-aligned at the bottom of the modal, placing it outside the natural thumb zone for right-handed users - set width to 100% or align to the right/bottom-center.
[high] The fixed bottom tab bar overlaps the main content's primary action buttons (like 'Choose deck'), blocking clicks - add padding-bottom equal to the tab bar height to the main scrollable container.
[medium] The text input field is vertically centered with excessive empty space above and below, forcing users to move their thumb far from the keyboard - anchor the input field closer to the bottom of the modal or position it just above the 'Save' button.
[low] The background page content (e.g., table stats) remains visible behind the modal without a strong blur, creating visual noise that competes with the dialog - apply a stronger backdrop-filter: blur(8px) and darker overlay to the modal backdrop.
VERDICT: fix first

## phone_03_digital_empty.png

### Reviewer A

[high] Fixed bottom tab bar #mobile-tabs overlaps and intercepts clicks for the 'Choose deck' button - add `padding-bottom: 64px` to the main content container or adjust z-index/pointer-events on the modal overlay.
[medium] The 'Close' button in the modal lacks visual prominence and sufficient touch target size - increase padding to `12px 24px` and set a solid background color with high contrast against the dark modal.
[low] The hexagonal score containers for 'Cam' and 'Digi' have inconsistent vertical alignment relative to their labels - apply `display: flex; flex-direction: column; align-items: center; gap: 8px` to the wrapper elements.
[medium] The background content behind the modal is not sufficiently dimmed, reducing focus on the active state - increase the overlay opacity to `rgba(0,0,0,0.7)` or apply a `backdrop-filter: blur(4px)`.
[low] The top navigation bar elements are clipped and illegible at the 390px viewport width - implement horizontal scrolling with `overflow-x: auto` or collapse items into a hamburger menu.
[medium] The 'Choose deck' button is visually obscured by the modal overlay and bottom tab bar interference - ensure the modal has a higher z-index than #mobile-tabs and reposition the button above the fold.
VERDICT: fix first

### Reviewer B

[high] The "Close" button in the modal is undersized and poorly placed for thumb reach; move it to a full-width footer or increase padding to ensure a tap target ≥ 48px.
[high] The fixed bottom tab bar overlaps the 'Choose deck' button, blocking interaction; add `padding-bottom: calc(var(--tab-height) + env(safe-area-inset-bottom))` to the main content container.
[medium] The "Connecting..." status text is too dim and low-contrast against the dark background; increase opacity or use a lighter color like `#E2E8F0` to meet WCAG readability standards.
[low] The top header controls are cramped and partially obscured by the status bar area; add safe-area padding and increase vertical spacing for touch targets.
[medium] The "Play with digital cards..." text at the bottom is cut off by the viewport edge; ensure the footer content has sufficient margin or is scrollable within the main view.
[low] The hexagonal dice graphics lack clear interactive states or borders, making them look like static images rather than game elements; add a subtle border or hover/active state styling.
VERDICT: fix first

## phone_07_digital_opponent.png

### Reviewer A

[high] The fixed bottom tab bar overlaps and intercepts clicks for the 'Choose hero' button at the bottom of the video area - add `padding-bottom: 80px` to the main content container or adjust the `bottom` position of the action button.
[medium] The text label 'Choose hero' contradicts the automated test expectation of 'Choose deck', indicating inconsistent UI copy - update the button text to match the expected game state terminology.
[low] The tooltip regarding portrait video rotation overlaps the center of the camera feed and lacks a dismiss control - add a close icon or auto-hide logic after 5 seconds.
[medium] The action buttons at the bottom ('Show whole table', 'Seat code') have inconsistent widths despite similar content length - apply `flex: 1` to equalize their widths.
[low] The device and audio input dropdowns span full width while other controls are centered, creating a disjointed visual rhythm - constrain the dropdowns to match the width of the button group above them.
[medium] The 'Focus' slider lacks a visible numeric value or percentage indicator next to the label - add a dynamic text element displaying the current focus value.

VERDICT: fix first

### Reviewer B

[high] The fixed bottom tab bar (#mobile-tabs) overlaps and intercepts taps for the "Choose hero" / "Choose deck" button at the bottom of the video area - add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the main container or adjust the z-index/layout flow so the button is fully visible above the tab bar.
[medium] The action icon buttons (refresh, edit, grid) below the dropdowns are too small for reliable touch interaction - increase their dimensions to at least `min-width: 44px; min-height: 44px` with appropriate padding.
[medium] The "Show whole table" and "Seat code ERAB5T" buttons at the bottom of the screen are cut off by the viewport edge - ensure they have sufficient `margin-bottom` to clear the fixed bottom tab bar and remain fully tappable.
[low] The energy adjustment buttons (+, -, reset) in the top right overlay are visually cramped and likely below the 44px tap-target threshold - increase their size or add transparent padding to expand the hit area without altering the visual design.
VERDICT: fix first

## phone_08_webcam_room.png

### Reviewer A

[high] The fixed bottom tab bar (#mobile-tabs) overlaps and intercepts clicks for the 'Choose hero/deck' button at the bottom of the video area - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the main content container.
[medium] The "Focus" slider track is disproportionately short compared to the full width of the control panel - set the slider input width to `100%` or a fixed percentage like `80%`.
[low] The action buttons at the bottom ("Show whole table", "Seat code") have inconsistent widths and padding - apply a uniform `min-width` or use a CSS grid layout for the button container.
[medium] The text inside the video overlay tooltip is cramped with tight line spacing - increase `line-height` to 1.5 and add horizontal `padding` to improve readability.
[low] The "Host (you)" badge in the top right has low contrast against the bright green background - add a semi-transparent dark backdrop or drop shadow to ensure legibility.
[high] The bottom row of dice buttons is clipped at the screen edge with no visible margin - increase the bottom padding of the scroll container to prevent content from hiding behind the browser UI.
VERDICT: fix first

### Reviewer B

[high] The fixed bottom tab bar (#mobile-tabs) intercepts clicks and visually overlaps the "Choose hero" / "Choose deck" button at the bottom of the video area - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the main container to push content above the fixed bar.
[medium] The circular mic/camera toggle buttons are too small for reliable thumb tapping and sit outside the primary thumb zone - increase tap targets to at least 48x48px using `min-width: 48px; min-height: 48px;` and move them closer to the bottom of the screen.
[medium] The "Seat code AZH8KA" button text is long, risking awkward wrapping on smaller mobile screens - add `white-space: nowrap; overflow: hidden; text-overflow: ellipsis;` or truncate the code visually while keeping it copyable.
[low] The dice buttons (d20, d6) at the very bottom are cut off by the viewport edge and likely fall under the fixed tab bar - ensure they have sufficient margin-bottom or move them into a scrollable area above the tab bar.
VERDICT: fix first

## phone_08b_webcam_full.png

### Reviewer A

[high] Fixed bottom tab bar overlaps and intercepts clicks for the 'Choose hero' button - add `padding-bottom: 80px` to the main content container or set `z-index` of interactive elements higher than the tab bar.
[medium] Video overlay controls (mana/undo) are cramped and misaligned against the right edge of the video frame - apply `right: 16px` and `gap: 8px` to the control group container.
[medium] Portrait orientation warning tooltip has low contrast text on a semi-transparent background - change background to solid `#1a1a1a` and add `box-shadow: 0 4px 12px rgba(0,0,0,0.5)`.
[medium] 'Focus' slider label is vertically misaligned with the slider track - use `display: flex; align-items: center; gap: 8px` on the slider wrapper.
[low] Bottom action buttons ('Show whole table', 'Seat code') have inconsistent padding and border radii - standardize to `padding: 12px 24px` and `border-radius: 8px`.
[low] Top header 'Host's table' text is too close to the top bezel area on notched devices - add `margin-top: env(safe-area-inset-top)` or `padding-top: 16px`.
VERDICT: fix first

### Reviewer B

[high] The fixed bottom tab bar (#mobile-tabs) intercepts clicks and visually covers the "Choose hero" / "Choose deck" button at the bottom of the video feed - add `padding-bottom: calc(env(safe-area-inset-bottom) + 64px)` to the main container or increase the z-index of the primary action button.
[medium] The mic and camera toggle buttons below the video feed are approximately 32x32px, which is well below the 44px minimum tap target size - increase the button dimensions to at least `width: 44px; height: 44px`.
[medium] The three circular control icons (refresh, edit, grid) located above the Focus slider are too small for comfortable thumb interaction - wrap them in a container with `min-height: 48px` and add vertical padding.
[low] The "Show whole table" and "Seat code AZH8KA" buttons at the bottom of the screen are positioned outside the natural thumb zone and require stretching to reach - move these secondary actions into a collapsible bottom sheet or an overflow menu.
[low] The text inside the "Your video is portrait..." overlay wraps awkwardly across five lines, creating a bulky visual block - apply `text-wrap: balance` to the paragraph element to improve readability.

VERDICT: fix first

## All high findings

- **desktop_01_lobby.png**: [high] The fixed bottom tab bar overlaps and intercepts clicks for the 'Choose deck' button on mobile - add `padding-bottom: 60px` to the main content container or use a CSS media query to adjust layout when `#mobile-tabs` is visible. [high]
- **desktop_01_lobby.png**: [high] The "Set name" button in the top-right corner has insufficient contrast against the dark background making it hard to see - increase text color brightness or add background/border for better visibility. VERDICT: fix first
- **desktop_01_lobby.png**: [high] The fixed bottom tab bar `#mobile-tabs` overlaps and intercepts clicks for the 'Choose deck' button on the digital table - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the main content container or use a `z-index` fix if the overlap is unintended.
- **desktop_01b_lobby_full.png**: [high] Fixed bottom tab bar `#mobile-tabs` intercepts clicks on the 'Choose deck' button on mobile - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the digital table container.
- **desktop_01b_lobby_full.png**: [high] Fixed bottom tab bar `#mobile-tabs` intercepts clicks on the "Choose deck" button on mobile - add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the digital table container or hide tabs when in game view.
- **desktop_02_create.png**: [high] The modal overlay is missing a semi-transparent dark backdrop (`background: rgba(0,0,0,0.5)`), leaving background elements fully legible and breaking visual focus.
- **desktop_02_create.png**: [high] On mobile viewport, the fixed bottom tab bar (#mobile-tabs) overlaps the "Choose deck" button making it unclickable - add `padding-bottom: 60px` to the main content area or adjust z-index stacking context.
- **desktop_02_create.png**: [high] Fixed bottom tab bar `#mobile-tabs` intercepts clicks on the "Choose deck" button at 390x844 - add `padding-bottom: calc(env(safe-area-inset-bottom) + var(--tabbar-height))` to the main scroll container or use `scroll-margin-bottom` on the target element.
- **desktop_02_create.png**: [high] Modal close button `.modal-close` is ~24px, below the 44px minimum tap-target size - increase hit area with `padding: 10px; margin: -10px;` or set explicit `min-width/min-height: 44px`.
- **desktop_03_digital_empty.png**: [high] Fixed bottom tab bar `#mobile-tabs` overlaps and intercepts clicks on the "Choose deck" button at mobile widths - add `padding-bottom: 60px` to the main content container or adjust z-index/pointer-events on the modal overlay.
- **desktop_03_digital_empty.png**: [high] The "Close" button in the modal is vertically misaligned (shifted right of center) and has a tap target height < 44px - apply `display: flex; align-items: center; justify-content: center; min-height: 44px;` to `.modal-btn`.
- **desktop_03_digital_empty.png**: [high] The "Choose deck" button at the bottom is obscured by the fixed navigation bar on mobile viewports - add `margin-bottom: calc(var(--tab-bar-height) + 16px)` to the main content container.
- **desktop_04_deck_modal.png**: [high] The modal's close '×' icon has insufficient contrast against the dark header background and is too small for a reliable touch target - increase font-size to 20px, add padding: 8px, and set color to var(--text-secondary) or #aaa.
- **desktop_04_deck_modal.png**: [high] On mobile viewports, the fixed #mobile-tabs bar overlaps the main content area's bottom controls (like 'Choose deck') - add padding-bottom: 60px (or height of tab bar) to the main layout container or body when the modal is closed.
- **desktop_04_deck_modal.png**: [high] Fixed bottom tab bar (#mobile-tabs) overlaps and intercepts clicks for the 'Choose deck' button on mobile - add `padding-bottom: 64px` to the main container or use `z-index` and `pointer-events` management to prevent overlap.
- **desktop_05_digital_hand.png**: [high] The `#mobile-tabs` navigation bar overlaps and blocks interaction with the 'Choose deck' button at the bottom of the screen - add `padding-bottom: 60px` to the main container or adjust `bottom` positioning for interactive elements.
- **desktop_05_digital_hand.png**: [high] The 'Loaded Rhinar Blitz Deck' notification toast overlaps the graveyard zone label, reducing readability - position it with `bottom: 80px` or add `z-index` layering with proper offset.
- **desktop_05_digital_hand.png**: [high] The fixed bottom tab bar `#mobile-tabs` overlaps and intercepts clicks for the 'Choose deck' button on mobile viewports - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the main table container or adjust z-index/positioning.
- **desktop_05_digital_hand.png**: [high] The right sidebar containing chat and logs occupies fixed desktop space that should be collapsible or hidden on smaller screens to prevent the main game board from being compressed - apply `@media (max-width: 1024px) { .sidebar { display: none; } }`.
- **desktop_06_card_menu.png**: [high] The context menu overlaps and obscures the cards in the hand area at the bottom-left - apply a higher z-index to the hand container or reposition the menu trigger.
- **desktop_06_card_menu.png**: [high] The context menu overlaps the hand cards in the bottom-left quadrant, blocking interaction with those cards - anchor the menu to the right of the trigger card or implement a swipe-to-dismiss gesture for the underlying layer.
- **desktop_06_card_menu.png**: [high] The context menu items ("To arena", "Pitch", etc.) are stacked vertically with tight spacing, risking accidental taps on adjacent zones - increase the vertical padding of list items to ensure a total tap target height of at least 48px.
- **desktop_07_digital_opponent.png**: [high] The "Rolling for first player" modal overlay lacks a semi-transparent backdrop mask, causing the background game state to remain fully visible and distracting; add `background: rgba(0,0,0,0.5)` to the modal wrapper.
- **desktop_07_digital_opponent.png**: [high] On mobile viewports, the fixed bottom tab bar overlaps the primary action area; add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the main game container to prevent interception.
- **desktop_07_digital_opponent.png**: [high] Fixed bottom tab bar `#mobile-tabs` intercepts clicks on the 'Choose deck' button on mobile viewports - add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the main game container or conditionally hide tabs during modal states.
- **desktop_08_webcam_room.png**: [high] The fixed bottom tab bar `#mobile-tabs` overlaps and intercepts clicks for the 'Choose deck' button on mobile viewports - add `padding-bottom: 64px;` to the main table container or adjust `z-index` and pointer-events.
- **desktop_08_webcam_room.png**: [high] Fixed bottom tab bar `#mobile-tabs` intercepts clicks on the 'Choose deck' button - add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the main table container or hide tabs when modal is active.
- **desktop_08_webcam_room.png**: [high] Bottom toolbar icons are spaced too tightly and likely fall below the 44px minimum touch target size - increase icon button padding to ensure `min-width: 44px` and `min-height: 44px` hit areas.
- **desktop_08_webcam_room.png**: [high] Top navigation bar items are vertically compressed and touch targets are too small for mobile use - enforce `min-height: 44px` on all header interactive elements and increase vertical padding.
- **desktop_08b_webcam_full.png**: [high] The fixed bottom tab bar (#mobile-tabs) overlaps and intercepts clicks for the 'Choose deck' button on mobile viewports - add `padding-bottom: calc(var(--tab-bar-height) + 1rem)` to the main table container or use a media query to adjust z-index/positioning.
- **desktop_08b_webcam_full.png**: [high] The fixed bottom tab bar `#mobile-tabs` overlaps and intercepts clicks for the 'Choose deck' button on mobile viewports - add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the main table container or use a media query to hide/relocate `#mobile-tabs` during active gameplay.
- **desktop_08b_webcam_full.png**: [high] The "Close" button in the central modal has a tap target height of ~32px which is below the 44px minimum accessibility standard - increase vertical padding to ensure `min-height: 44px`.
- **phone_01_lobby.png**: [high] The fixed bottom tab bar (#mobile-tabs) overlaps and intercepts clicks for the 'Join' / 'Choose deck' buttons at the bottom of the screen - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the main content container.
- **phone_01_lobby.png**: [high] The link icon button lacks a text label and sits isolated below "Create Game", making its function ambiguous; add `aria-label="Copy Link"` and consider merging it into an icon-only variant of the primary buttons to reduce vertical clutter.
- **phone_01_lobby.png**: [high] The fixed `#mobile-tabs` element creates a z-index or layout collision that intercepts clicks on primary actions like "Choose deck" and "Join"; add `padding-bottom: calc(var(--tab-height) + 16px)` to the main content wrapper to prevent overlap.
- **phone_01b_lobby_full.png**: [high] The fixed bottom tab bar overlaps and intercepts clicks for the 'Choose deck' button; add `padding-bottom: 80px` to the main content container or `margin-bottom` to the button.
- **phone_01b_lobby_full.png**: [high] The link icon button below '+ Create Game' is too short vertically and lacks a label - increase height to 44px and add `aria-label="Copy Link"`.
- **phone_01b_lobby_full.png**: [high] The fixed bottom tab bar covers the 'Choose deck' button on the digital table view - add `padding-bottom: env(safe-area-inset-bottom) + 60px` to the main container or adjust z-index.
- **phone_02_create.png**: [high] The fixed bottom tab bar overlaps and intercepts clicks for the 'Choose deck' button - add `padding-bottom: 64px` to the main content container or use a spacer element above the footer.
- **phone_02_create.png**: [high] The modal close 'x' button is undersized (~24px) and positioned in the top-right corner, making it difficult to tap with a thumb - increase padding to ensure a 44x44px touch target.
- **phone_02_create.png**: [high] The fixed bottom tab bar overlaps the main content's primary action buttons (like 'Choose deck'), blocking clicks - add padding-bottom equal to the tab bar height to the main scrollable container.
- **phone_03_digital_empty.png**: [high] Fixed bottom tab bar #mobile-tabs overlaps and intercepts clicks for the 'Choose deck' button - add `padding-bottom: 64px` to the main content container or adjust z-index/pointer-events on the modal overlay.
- **phone_03_digital_empty.png**: [high] The "Close" button in the modal is undersized and poorly placed for thumb reach; move it to a full-width footer or increase padding to ensure a tap target ≥ 48px.
- **phone_03_digital_empty.png**: [high] The fixed bottom tab bar overlaps the 'Choose deck' button, blocking interaction; add `padding-bottom: calc(var(--tab-height) + env(safe-area-inset-bottom))` to the main content container.
- **phone_07_digital_opponent.png**: [high] The fixed bottom tab bar overlaps and intercepts clicks for the 'Choose hero' button at the bottom of the video area - add `padding-bottom: 80px` to the main content container or adjust the `bottom` position of the action button.
- **phone_07_digital_opponent.png**: [high] The fixed bottom tab bar (#mobile-tabs) overlaps and intercepts taps for the "Choose hero" / "Choose deck" button at the bottom of the video area - add `padding-bottom: calc(env(safe-area-inset-bottom) + 60px)` to the main container or adjust the z-index/layout flow so the button is fully visible above the tab bar.
- **phone_08_webcam_room.png**: [high] The fixed bottom tab bar (#mobile-tabs) overlaps and intercepts clicks for the 'Choose hero/deck' button at the bottom of the video area - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the main content container.
- **phone_08_webcam_room.png**: [high] The bottom row of dice buttons is clipped at the screen edge with no visible margin - increase the bottom padding of the scroll container to prevent content from hiding behind the browser UI.
- **phone_08_webcam_room.png**: [high] The fixed bottom tab bar (#mobile-tabs) intercepts clicks and visually overlaps the "Choose hero" / "Choose deck" button at the bottom of the video area - add `padding-bottom: calc(60px + env(safe-area-inset-bottom))` to the main container to push content above the fixed bar.
- **phone_08b_webcam_full.png**: [high] Fixed bottom tab bar overlaps and intercepts clicks for the 'Choose hero' button - add `padding-bottom: 80px` to the main content container or set `z-index` of interactive elements higher than the tab bar.
- **phone_08b_webcam_full.png**: [high] The fixed bottom tab bar (#mobile-tabs) intercepts clicks and visually covers the "Choose hero" / "Choose deck" button at the bottom of the video feed - add `padding-bottom: calc(env(safe-area-inset-bottom) + 64px)` to the main container or increase the z-index of the primary action button.
