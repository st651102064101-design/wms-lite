# Receive → putaway shortcut (clean)

Approved 2026-12-15. Goal: cut the two-workflow gap after receive without clutter.

## Behavior

1. **Receive location step**  
   When the suggested location is RCV, show one short mute line:  
   `ยิงป้ายแร็คถ้าเก็บเลย`  
   No new chips or buttons. Scanning a rack/slot already works.

2. **After confirm receive**  
   If any draft line in that GR went to an RCV location (not DAMAGE):  
   open a Sheet with only two actions:  
   - Primary **เก็บเข้าแร็ค** → putaway  
   - Secondary **รับต่อ** → back to receive list for this flow  

   Putaway routing:  
   - 1 RCV pallet and 0 loose RCV rows → `#/move/t/<pallet_id>`  
   - 1 loose RCV row and 0 pallets → `#/move/r/<stock_id>`  
   - else → `#/move` (existing “รอเก็บเข้าแร็ค” list)

   If nothing was staged to RCV, keep current behavior (back to receive).

## Non-goals

- Changing `suggestLocation` default away from RCV  
- Merging receive and move into one wizard  
- Auto-navigate without asking
