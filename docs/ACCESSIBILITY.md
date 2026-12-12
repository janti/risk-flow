# Accessibility (Sprint 11)

Target: **WCAG 2.2 AA** on employee, manager, and admin journeys. No new modules were added.

## Fixes

- Skip link moves focus to `#main-content` (`tabindex="-1"`).
- Mobile menu: `aria-expanded`, Esc closes, focus returns to the opener (Radix Sheet).
- Form create uses a Sheet dialog (focus trap, Esc), not a custom overlay.
- Tables: `caption`, `scope`, horizontal scroll. The risk list is cards below the `md` breakpoint.
- Matrix cells: `aria-label` and `aria-pressed`.
- Error state: `role="alert"` and `aria-live="assertive"`.
- Notification bell: `aria-haspopup` / `aria-expanded`.
- Global risk search (`/`) is combobox + listbox.
- `prefers-reduced-motion` disables animations.
- `muted-foreground` darkened for contrast.
- `html lang` follows the user language.

## Tested paths

| Role | Path | Mobile |
|---|---|---|
| Employee | home → own actions | yes |
| Admin | skip link, risk list, search `/` | yes (cards) |
| Admin | audit, notifications, form create | partial |

Playwright: `tests/e2e/accessibility.spec.ts`, `tests/e2e/app-shell.spec.ts`.

## Automated axe scan (Sprint 13)

`tests/e2e/axe.spec.ts` runs `@axe-core/playwright` with the WCAG 2.0/2.1/2.2 A and AA rule tags on: login, admin home, new risk, actions, settings (users, roles, forms, modules, organization, audit), risk register, risk detail, risk manager analytics, employee mobile home and the mobile navigation sheet. Any violation fails the test, and the test runs in the CI Playwright job. First run: 0 violations on all scanned pages. axe covers only part of WCAG; the manual checks above still apply. Run locally with `pnpm test:a11y`.

## Non-critical open items

- The form editor drag-and-drop supports keyboard (`@dnd-kit` KeyboardSensor), but touch targets are dense.
- PDF summary is ASCII Helvetica; a screen reader does not read the downloaded PDF.
- Accessibility of real S3 and ClamAV is out of this sprint.
