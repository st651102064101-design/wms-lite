# Stock PC table (dense rows)

## Goal
On desktop, stock list shows many products per screen as a full-width data table so lazy users scan without scrolling card stacks. Mobile stays card UI.

## Decisions
- Width: full content area (not 760px) when list-only on ≥768px for stock.
- Density: max columns in one row — name/SKU, status, on-hand, pack conversion, available, allocated, locations (up to 3 +N).
- Approach: reuse `.rep` / `.repwrap`; dual render — cards for `<768px`, table for `≥768px` (CSS show/hide). Keep current card markup for phones (do not use `.rep` mobile card transform).
- Category: group header row spanning columns (same as current `cathd`), not a column.
- Hit types (location / LPN / S/N): keep short card sections above the product table.
- Row click → `#/stock/p/<id>`; LOW/OUT left accent; sticky header; no in-row action buttons.
- Scope: stock product list only. Receive/issue lists unchanged. Detail pane after select unchanged (narrow list + detail).

## Out of scope
- Sorting by column click
- Inline edit / multi-select
- Changing mobile card layout
- Receive/issue table variants
