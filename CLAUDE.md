# CLAUDE.md — منصة «متابعة»

## What this is
A local, free, zero-account web platform for a supervising first party (الطرف الأول) — training demo with fictional data, representing no real organization — to track transactions, consultant deliverables, consultant team attendance/coverage, field observations and contractual facts across three sites ("موقع X", "Y", "Z" — placeholder names, keep them as-is and make them editable in Admin).

## Source of truth (read before coding)
1. `docs/التصور.md` — approved product concept (Arabic). Requirements, workflows, fields, roles, acceptance criteria (section 9). **Implement section 8 "النسخة الأولى" scope.**
2. `docs/DESIGN.md` — design system and screen specs (by the product designer). Follow tokens, layout, components and copy exactly.
3. `docs/contract-spec.docx` — raw contract spec; reference only.

## Hard rules (non-negotiable)
- **Never compute or display penalty/fine amounts (no money anywhere).** Contractual facts show clause, dates, duration, evidence links, status, decision note only.
- "Overdue/متأخر" is a **computed flag** (open + past due date), never a manual status.
- Deliverables: submission due = approval due − 14 days (confirmed contract rule). Receiving a deliverable auto-creates a linked internal review transaction assigned to the reviewer. Resubmission after "معاد للاستكمال" increments version and keeps prior versions + review notes.
- Only role "معتمد" can approve a deliverable — enforce on the server.
- Absence is never auto-classified as unjustified; it stays "بانتظار المراجعة" until an authorized reviewer decides. Every attendance record stores its source (import/manual + who).
- Site/department/record-type **scopes enforced server-side** on every query and every by-id fetch (acceptance criterion #3).
- Append-only audit log for every create/update/status change/approval with user, role, timestamp, before/after JSON.
- Every open record shows owner + due date + next step.
- Org units (`org_units`, phase 1 of the department-wide platform): every record has `org_unit_id`; user scope includes `scope_units` (a unit covers its subtree). Apply `scope.applyUnit` next to `applySite` in every query; new records get their unit via `resolveOrgUnit`. Unit names are data (Admin), never code.
- Financial KPIs (future KPI module) are shown as ratios/percentages only — never amounts.

## Stack (fixed)
- Node 26 (already installed). **No native modules.** Database: built-in `node:sqlite` (`DatabaseSync`), file at `data/mutaba.db`.
- Server: Node + Express (or Hono) + TypeScript (run with `tsx`), REST JSON under `/api`.
- Client: React 19 + TypeScript + Vite + Tailwind CSS v4 + lucide-react + TanStack Query + React Router. Fonts via `@fontsource/*` (offline). `dir="rtl"` `lang="ar"`.
- Auth for the local prototype: a login screen listing seeded demo users (no passwords needed) + a role switcher in the top bar; store the user id in a signed cookie/session. Design it so real auth can replace it later.
- Attachments: stored on disk under `data/uploads/`, metadata in DB.
- CSV import for attendance; CSV export on every list.
- One command to run everything: `npm install` then `npm run dev` (concurrently server + Vite, Vite proxies `/api`). Also `npm run build && npm start` serving the built client from the server on port 4173. Also `npm run seed` to reset demo data.
- Windows host, git-bash. Use cross-platform npm scripts.

## Seed data (realistic, clearly demo)
- Sites: موقع X، Y، Z. Departments: التشغيل، الصيانة، الجودة، السلامة، الحشود، تجربة الزائر.
- Users: one per role (قيادي، مشرف الطرف الأول ×2 with different site scopes, منفذ، معتمد، مدير المنصة). Arabic names, marked تجريبي.
- Job positions from the concept appendix A (مدير المشروع، مدير الموقع per site، engineers، specialists، technicians 3 shifts، loaded roles flagged "محمّلة"). Required counts are **unknown** — seed placeholder counts and show a visible "عدد افتراضي — للحسم" note.
- ~25 employees, 60 days of attendance with a mix of statuses and sources, a few vacancies and pending justifications.
- ~40 transactions across types/statuses, some overdue, 3 meetings with decisions converted to tasks.
- ~20 deliverables across all review-cycle states, including the "الجدول الزمني" deliverable, with versions and review notes.
- ~20 observations across states incl. reopened.
- A handful of contractual facts linked to evidence records (no amounts).
- Dates relative to "today" so overdue/due-soon always look right.

## Quality bar
- Production-grade code structure: `server/` (db, schema/migrations, repositories, routes, scope middleware, audit), `client/` (features per module, shared components from DESIGN.md).
- Every dashboard KPI drills down to a filtered list whose count matches the KPI (criterion #1).
- Typecheck clean (`npm run typecheck`). Add a small test suite (vitest) covering: scope enforcement, overdue computation, deliverable versioning + auto review transaction, approve-only-by-approver, no money fields in API responses.
- Fully Arabic UI. No lorem ipsum. No English visible to the user except where data is English.

## Telegram channel (V1.1)
- Spec: `docs/telegram-spec.md`. Code: `server/telegram/`.
- `dispatcher.ts#handleUpdate(deps, update)` is the ONLY entry point for updates; `bot.ts` is a thin grammy adapter (long polling) that also starts the outbox worker and the 08:00 Riyadh digest.
- Handlers (`handlers/*.ts`) resolve the user from the linked chat (`service.telegramCtx`) and call the scoped repository functions; never write SQL for business changes from bot code.
- `transport.ts` defines `TelegramTransport` + `FakeTelegramTransport`; tests in `tests/telegram-bot.test.ts` drive full flows with no network.
- Outbox rows store only the record reference; messages are rendered at delivery time for the recipient (`outbox.ts#renderOutbox`) honoring `TELEGRAM_DETAIL=minimal`.
- Telegram rejects URL buttons to localhost/private hosts: links fall back to text (`format.ts#canUseUrlButton`).
- No deliverable approval, justification decisions, observation verification or contractual facts via Telegram.
- Never read or print `.env`; never log Telegram errors objects (URLs contain the token).
