# Lives and Tour Stamp Rally Implementation Plan

> Execution: inline in the authoring session (superpowers:executing-plans), test-first.

**Goal:** Admins register lives; fans collect a stamp by tapping the venue's NFC tag.
**Architecture:** Two new D1 tables, new routes in a separate `src/lives.js`, static pages/scripts in `public/`.
**Tech Stack:** Cloudflare Workers, D1, node:test.
**Spec:** `docs/superpowers/specs/2026-12-25-karen-lives-stamps-design.md`

## Global Constraints
- Schema changes are additive (`CREATE TABLE IF NOT EXISTS`); existing rows stay.
- Check-in codes are random, returned only to admins, never committed.
- Times are entered and shown in JST (`YYYY-MM-DDTHH:MM`).
- Admin check-ins are excluded from visitor counts and CSV.

## Review Focus
- Tapping twice adds one stamp. / Closing time before opening time is rejected.
- A regenerated code kills the old tag. / Fans never receive any code from the API.
- Login-then-return only goes back to `/checkin/` (no open redirect).

## Tasks
1. **API** (`schema.sql`, `src/lives.js`, `src/worker.js`, `test/lives.test.js`)
   - `GET|POST /api/admin/lives`, `POST /api/admin/lives/:id[/delete|/code]`, `GET /api/admin/lives/:id/visitors[.csv]`
   - `GET /api/checkin?c=`, `POST /api/checkin {c}`, `GET /api/stamps`
   - Deleting a member or a live removes its stamps.
2. **Pages** (`public/checkin/`, `public/mypage/`, `public/assets/admin-lives.js`, `public/assets/qrcode.js`, `src/admin-page.js`)
   - Verify in a real browser: register a live, show QR, join from the check-in page, stamp, stamp book.
3. **Release**: README, apply `schema.sql` to remote D1, deploy, verify, push.
