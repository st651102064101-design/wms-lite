# Back button on all in-app screens

Approved 2026-12-15.

## Behavior

Replace bare `<h1>` headers with `top_()` (back + title) on every in-app screen that was missing it:

รับเข้า, เบิก/ขาย, งานของฉัน, ติดตาม, ฉัน, สต็อก, ย้าย/เก็บ, นับสต็อก, ข้อมูลหลัก, รายงาน (+ masterMenuHtml for pallets/assets).

Leave login / setup as plain `<h1>`.

Parents adjusted so back leaves section roots sensibly: stock/report/master menu → `App.home()` when on the root list; todo → `App.home()`.
