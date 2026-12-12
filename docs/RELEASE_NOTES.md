# Release notes

## Sprint 13 — accessibility scan and asynchronous exports

- Automated WCAG 2.2 AA scan with `@axe-core/playwright` (`tests/e2e/axe.spec.ts`, `pnpm test:a11y`) runs in the CI Playwright job. 0 violations on the scanned pages.
- CSV/PDF risk exports run in the worker: `POST /exports` returns 202, the UI follows the job status and shows a download link, and the requester gets an `export.ready` notification. Files expire after 24 hours.
- **Breaking:** `GET /exports/risks.csv` and `GET /exports/risks.pdf` are removed.
- New table `export_jobs` (FORCE RLS). Migration `20261212100000_sprint_13_export_jobs`.
- The `.gitignore` rules for `backups/` and `exports/` are anchored to the repository root. Before, they also ignored `apps/web/app/api/v1/tenants/[tenantSlug]/exports/`.
- `scripts/playwright-webserver.mjs` reuses an existing e2e database directory instead of failing on `initdb`.

## Sprint 12 — pilot-ready MVP

- Staging/production split via `APP_ENV` and secret validation.
- `GET /ready` (PostgreSQL + Redis). `GET /health` remains liveness.
- In-process rate limit on mutations and login (`429 rate_limited`, `Retry-After`).
- Security headers: CSP, HSTS in production, COOP/CORP.
- Backup and restore drill: `pnpm ops:backup`, `pnpm ops:restore-drill`.
- Tenant export and offboarding without app-role DELETE on audit.
- Audit retention is an owner-role DBA script (`pnpm ops:audit-retention`).
- Ops guides: deploy, onboarding, incident, pentest, go/no-go.

The application is not certified against ISO 27001/45001/31000. Standard guidance in the register is advisory, not audit mapping.

## Previous sprints

Sprints 01–11: shell, RLS, Auth.js, register, assessments, actions, dashboards, forms, modules, attachments, UX/accessibility.
