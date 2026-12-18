# SelX: quick-add supplier

Approved 2026-12-15 (lazy path).

## Behavior

When opening the searchable select (`SelX`) for `name="supplier_id"` and the user has `master` permission:

- Show a small **+** next to the title.
- Tap **+** → same overlay switches to a short form: name (required) + code (prefilled `SUP-NNN`, editable).
- **บันทึก** → `Repo.saveMaster('supplier', …)` → append/select the new option → close overlay (parent Sheet/form stays open).
- **ยกเลิก** → back to the list.
- No navigate to `#/master/supplier`. No nested `#sheet` (would wipe an open PO sheet; z-index under SelX).

## Non-goals

- Quick-add for customer/product (later if needed)
- Full master fields (phone, over-receive %)
