# Receive: soft LPN confirm (lazy + mistake catch)

Approved 2026-12-15.

## Behavior

On receive **เพิ่ม** (loc step), if disposition is not DAMAGE and `lpn` is empty:

1. `Sheet.choose` title `พาเลท?`
   - Primary: **ไม่มีพาเลท · รับเลย** → continue add as loose stock
   - Secondary: **มีพาเลท · ยิง LPN** → open existing LPN scan sheet (same as today’s button)
2. Close / dismiss → do nothing (stay on loc)

If LPN already set (scanned earlier), skip the sheet and add immediately.

Loc step button copy: `มีพาเลท · ยิง LPN` (optional path; scan LPN on loc still works).

## Non-goals

- Mandatory LPN
- Binding LPN after receive/post
- Changing putaway shortcut (v.283)
