# Pick warehouse: manage shortcut

Approved 2026-12-15 (lazy path).

## Behavior

In `GLOBAL.pickWh` Sheet.choose:

- If user has `master`, append **จัดการคลัง** (`+`) → `#/master/warehouse`.
- If only one warehouse and no `master`, keep the existing “คลังเดียว” message.
- If only one warehouse but has `master`, still open the sheet so they can tap manage.
