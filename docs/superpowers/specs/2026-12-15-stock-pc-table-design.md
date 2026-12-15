# Stock list density (cards, normal width)

## Goal
Stock list stays the same content width as other pages (~760px). Show all stock fields on each product card using compact layout — not a full-bleed table, no horizontal scrollbar.

## Decisions (v.293)
- Width: same as other list pages (`max-width: 760px` when list-only).
- UI: cards (`.card.stock-card`), not `<table>`.
- Layout: one compact card — product + status pill + on-hand; meta line (available / reorder / allocated / pack conversion); location line (up to 3 +N).
- Desktop tweaks: slightly tighter padding and qty size; wrap location text, no h-scroll.
- Hit types (location / LPN / S/N): short cards above products, unchanged.
- Scope: stock product list only.

## Supersedes
Earlier full-width `.rep` table approach (v.290–v.292) — reverted by product choice.
