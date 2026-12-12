import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { loginToTenant } from "./helpers/oidc-login";
import { openSeededRisk } from "./helpers/open-risk";

// Automated WCAG 2.2 AA smoke scan. axe finds only part of the WCAG issues;
// manual keyboard and screen-reader checks in docs/ACCESSIBILITY.md still apply.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectNoAxeViolations(page: Page, label: string): Promise<void> {
  await page.waitForLoadState("networkidle");
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const summary = results.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    targets: violation.nodes.slice(0, 5).map((node) => node.target.join(" ")),
  }));
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

test("login page has no axe violations", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByTestId("login-oidc")).toBeVisible();
  await expectNoAxeViolations(page, "/login");
});

test("tenant admin journey has no axe violations", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await loginToTenant(page, "acme-admin", "acme");
  await expectNoAxeViolations(page, "home (admin)");

  const paths = [
    "/t/acme/risks/new",
    "/t/acme/actions",
    "/t/acme/settings/users",
    "/t/acme/settings/roles",
    "/t/acme/settings/forms",
    "/t/acme/settings/modules",
    "/t/acme/settings/organization",
    "/t/acme/settings/audit",
  ];
  for (const path of paths) {
    await page.goto(path);
    await expect(page.locator("#main-content")).toBeVisible();
    await expectNoAxeViolations(page, path);
  }

  await page.goto("/t/acme/risks");
  await expectNoAxeViolations(page, "/t/acme/risks");
  await openSeededRisk(page);
  await expect(page.getByTestId("risk-detail")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("risk-assessment-panel")).toBeVisible({ timeout: 15_000 });
  await expectNoAxeViolations(page, "risk detail");
});

test("risk manager analytics has no axe violations", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await loginToTenant(page, "acme-risk-manager", "acme");
  await page.goto("/t/acme/analytics");
  await expect(page.getByTestId("analytics-dashboard")).toBeVisible({ timeout: 15_000 });
  await expectNoAxeViolations(page, "/t/acme/analytics");
});

test("employee mobile home has no axe violations", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await loginToTenant(page, "acme-employee", "acme");
  await expectNoAxeViolations(page, "home (employee, mobile)");
  await page.getByTestId("open-sidebar").click();
  await expectNoAxeViolations(page, "mobile navigation sheet");
});
