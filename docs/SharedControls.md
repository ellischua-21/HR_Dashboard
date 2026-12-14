# Shared controls and toolbars

`public/css/Styles.css` defines the shared appearance for existing pages and
forms, including fields created by JavaScript. New ordinary inputs, selects,
textareas, and buttons inherit these rules without a page-specific style.

## Required layout check

Apply this to every new or changed surface, including features added to an
already reviewed page, generated fields and nested dialogs. Keep the result
short: one reference and up to five observable outcomes for the current change.

1. **Name the reference.** Inspect an existing matching toolbar, panel stack or
   dialog and its CSS. Reuse the complete parent/child structure and relevant
   variant, not just its colors, input styling or button classes.
2. **Define the layout.** State which controls share a row, which fields form a
   group, the gap between sections, and what wraps at narrow widths. Filters
   and their actions use one wrapping toolbar when they belong on one row.
   Panels need an explicit outer gap; panel padding is internal. Ordinary form
   fields use a grid/stack with labels above controls, a full-width narrative
   field where appropriate, and one action row. Use existing spacing values;
   preserve table/print geometry and justified control variants.
3. **Trace rebuilding and states.** Check replaceChildren/innerHTML, generated
   date wrappers, repeated navigation, long/empty values, errors, busy state and
   conditionally hidden fields. Permanent action nodes and handlers must
   survive filter rebuilding. Hidden field groups must not leave empty rows.
4. **Inspect the actual result in source.** Follow the selector to its real
   element and parent, including responsive overrides and theme rules. Check
   the final diff against each outcome, and run relevant existing checks.
   Authorization, valid HTML, class presence and npm run check do not prove
   alignment, spacing or a working end-to-end feature.
5. **Report evidence accurately.** Name what changed, its matching reference,
   checks run and anything unverified. A known screenshot defect remains open
   until corrected. Browser Use remains prohibited and rendered checks remain
   user-owned; finish permitted source work without inventing a new approval
   gate or claiming unobserved visual verification.

## Shared controls

- `--control-height`: ordinary single-line fields and minimum button height.
- `--control-font-size`: consistent text size for fields and action buttons.
- `--control-padding` and `--control-radius`: field padding and corners.
- `--field-gap`: spacing between a label and its field.
- `--toolbar-gap`: spacing between filters and action controls.
- `--filter-width`: stable default toolbar field width, independent of options.

Use `.toolbar` for wrapping filter/action rows, `.filters` for a grid of dashboard
filters, `.fgrid` for form fields, and `.actions` for form action buttons. Existing
label selectors share one declaration block. Ordinary data-entry labels sit
above their fields; page-header filters follow the exception below. Buttons
align with field bottoms. A `.form-search` field can expand to use remaining
toolbar space. `.loading-slot` reserves spinner space even when empty so loading
does not move neighboring controls.

Page-header search/filter controls follow the user-approved Master List pattern:
no visible above-field labels or duplicate descriptions. Use concise search
placeholders and descriptive default/selection text such as All Companies,
All Departments and All Statuses. Keep an explicit accessible name using the
existing visually-hidden label text or aria-label; a placeholder is not the sole
accessible name. Preserve selected values and filter semantics. Apply this to
static and generated filters, including reload/reset paths. Distinguish date
ranges and Year/Status controls without adding above-field labels or putting
display wording into canonical values. This scoped filter-header direction
supersedes earlier visible-label requirements; ordinary form-entry labels remain.

Wrap related toolbar actions in `.toolbar-action-group` when they need to stay
together and align at the row edge. Its buttons keep intrinsic widths and wrap
as a group. Target direct toolbar actions or this group explicitly; broad
`.toolbar button` sizing also reaches generated date/time picker buttons.

Keep page-specific CSS for meaningful layout constraints, such as attendance day
navigation, time-record table columns, and document previews. Override shared
tokens when a component needs a different scale rather than copying field styles.
Checkboxes, radio buttons, hidden inputs, file controls, switches, and icon buttons
retain the behavior and geometry appropriate to their purpose. Multiline fields
keep their requested rows and resize vertically; they do not receive a fixed
single-line height.

Consistency is contextual and responsive: equivalent controls share typography,
padding, height and states, while widths adapt to labels and available space.
Keep related peer actions balanced within their group; text actions, icon/picker
buttons, table actions and full-width card actions are distinct variants. Do not
force all buttons to equal widths or stretch a lone toolbar action across a row.
Wrap groups deliberately on narrow layouts while preserving readable labels,
comfortable targets and visible focus. Scope responsive flex sizing to the
intended action-group members; nested date pickers and other icon controls must
not inherit growing text-action widths or shrink the adjacent input to clipping.
This direction supersedes earlier literal pixel/equal-width instructions when
they cause a responsive defect; preserve useful existing sizing in context.

In the Leave and generic applicant dialogs, generated date/time text fields
inherit the same `--control-height` as other single-line inputs. Their inline
picker buttons use that token for width, height, and minimum height so the
field and button align; avoid independent hardcoded date-control sizes.

Compact multi-choice filters can use a native `<details>` menu with labeled
checkboxes. Keep selected values while dates or other filters change, support
Escape and outside dismissal, and leave filtering until the existing Apply action.

Action buttons use short labels for their function: **Submit**, **Next**,
**Previous**, **Save**, **Approve**, **Reject**, **View**, **Open**, **Print**,
**Add**, **Delete**, **Clear**, and similar basic verbs. Keep the object or context
in the label when nearby actions would otherwise be ambiguous, such as **View Form**
beside **Logs**. Use an accessible name that identifies the target. Approval policy
and signature headings retain their full business terms, including **Executive
Approval**. Signature pads use **Clear** to start over; signatures are saved or
submitted directly without a separate acceptance button.
