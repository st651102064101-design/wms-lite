# UOM Ladder Legend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: executing-plans. Spec: `docs/superpowers/specs/2026-12-17-uom-ladder-legend-design.md`

**Goal:** บันไดนอนสำหรับคู่แปลง ≥ 2 บนการ์ดสต็อก · ชั้นเดียวคงข้อความ · ไม่แตะ packTxt

**Files:** `index.html` only (+ HANDOFF, this plan/spec)

## Task 1: Helper + test
- Add `uomLadderSteps(pairs)` and `uomLadderHtml(pairs)` next to `uomPairs`
- Self-test: 1 pair → text; 3 pairs → steps with ×6, ×4, ×80
- APP_VER → 410

## Task 2: Wire + CSS
- `unitLegend` uses `uomLadderHtml`; aria-label ยังเป็นข้อความเต็ม
- Sheet table: optional show ladder above list when ≥2 pairs
- CSS `.uom-lad*`

## Task 3: Ship
- HANDOFF, self-test, docker, commit/tag/push, APK
