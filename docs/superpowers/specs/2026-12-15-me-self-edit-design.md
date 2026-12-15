# Me: self profile edit (lazy)

Approved 2026-12-15.

## Behavior

1. Header user sheet (`pickUser`): add **ข้อมูลของฉัน** → `#/me` (before help).
2. `#/me`: button **แก้ข้อมูลตัวเอง** opens a short Sheet:
   - ชื่อ-นามสกุล (required)
   - ชื่อ (English) optional
   - PIN ใหม่ 4–6 หลัก (empty = keep)
3. `Repo.updateSelf({ full_name, name_en, pin }, ctx, key)`:
   - any logged-in user; only `ctx.user_id`
   - no role / warehouse / permission changes
   - PIN rules same as master (4–6 digits); clears lock counters on change
4. After save: refresh session user + header.

## Non-goals

- Editing other users
- Changing username / role / warehouses from this sheet
