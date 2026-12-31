import { test, expect, type Page } from "@playwright/test";
import { loginAs, signInEmailField } from "./helpers";

/**
 * SSO / Enterprise settings E2E (src/components/sso/sso-settings.tsx).
 * Seed the DB first: `npm run db:seed`. Seed admin creds: nextdashboards@gmail.com / admin123.
 *
 * The SSO page is only reachable when authenticated; visiting it logged out
 * redirects to /en/login.
 *
 * NOTE: these tests share the dev DB, so they must tolerate prior state — the
 * admin's tenant may already have an SSO connection from an earlier run. The
 * helpers below normalize to the expected starting state before each flow.
 */
test.describe("SSO / Enterprise settings", () => {
  test("redirects unauthenticated visitors to the login page", async ({ page }) => {
    await page.goto("/en/sso");
    await expect(page).toHaveURL(/\/en\/login/);
  });

  test("shows an inline SSO error when no connection matches the email", async ({ page }) => {
    await page.goto("/en/login");
    await page.waitForLoadState("networkidle");
    const email = signInEmailField(page);
    await expect(email).toBeEditable();
    await email.fill("no-sso@example.invalid");

    await page.getByRole("button", { name: /Sign in with enterprise SSO/i }).click();

    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "No SSO connection is configured for this email." }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/en\/login/);
  });

  test("shows a retryable error when the SSO start request fails", async ({ page }) => {
    await page.route(/\/api\/auth\/saml\/login\?/, (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "IdP unavailable" }),
      }),
    );

    await page.goto("/en/login");
    await page.waitForLoadState("networkidle");
    const email = signInEmailField(page);
    await expect(email).toBeEditable();
    await email.fill("sso-user@acme.example");

    await page.getByRole("button", { name: /Sign in with enterprise SSO/i }).click();

    await expect(
      page.getByRole("alert").filter({ hasText: "Could not start SSO. Please try again." }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/en\/login/);
    await expect(page.getByRole("button", { name: /Sign in with enterprise SSO/i })).toBeEnabled();
  });

  test("hands the browser to the identity provider on a successful SSO start", async ({ page }) => {
    await page.route(/\/api\/auth\/saml\/login\?/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ redirectUrl: "https://idp.sso-login.test/auth" }),
      }),
    );
    await page.route("https://idp.sso-login.test/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<title>IdP</title>" }),
    );

    await page.goto("/en/login");
    await page.waitForLoadState("networkidle");
    const email = signInEmailField(page);
    await expect(email).toBeEditable();
    await email.fill("sso-user@acme.example");

    const requestPromise = page.waitForRequest((request) =>
      request.url().includes("/api/auth/saml/login?email="),
    );
    await page.getByRole("button", { name: /Sign in with enterprise SSO/i }).click();

    const request = await requestPromise;
    expect(request.url()).toContain("email=sso-user%40acme.example");
    expect(request.headers()["accept"]).toContain("application/json");
    await expect(page).toHaveURL(/https:\/\/idp\.sso-login\.test\/auth/);
  });

  test("remembers a successful SSO domain and offers it on the next visit", async ({ page }) => {
    await page.route(/\/api\/auth\/saml\/login\?/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ redirectUrl: "https://idp.sso-login.test/auth" }),
      }),
    );
    await page.route("https://idp.sso-login.test/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<title>IdP</title>" }),
    );

    await page.goto("/en/login");
    await page.waitForLoadState("networkidle");
    await signInEmailField(page).fill("sso-user@acme.example");
    await page.getByRole("button", { name: /Sign in with enterprise SSO/i }).click();
    await expect(page).toHaveURL(/https:\/\/idp\.sso-login\.test\/auth/);

    await page.goto("/en/login");
    await page.waitForLoadState("networkidle");
    const pick = page.getByRole("button", { name: "Use acme.example" });
    await expect(pick).toBeVisible();
    await pick.click();
    await expect(signInEmailField(page)).toHaveValue("sso-user@acme.example");
  });

  test("offers one-click SSO when the email domain is discovered", async ({ page }) => {
    await page.route(/\/api\/auth\/saml\/discover\?/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ domain: "acme.example", sso: true, providerName: "Okta" }),
      }),
    );
    await page.route(/\/api\/auth\/saml\/login\?/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ redirectUrl: "https://idp.sso-login.test/auth" }),
      }),
    );
    await page.route("https://idp.sso-login.test/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<title>IdP</title>" }),
    );

    await page.goto("/en/login");
    await page.waitForLoadState("networkidle");
    const email = signInEmailField(page);
    await expect(email).toBeEditable();
    await email.fill("sso-user@acme.example");
    await email.blur();

    const discovered = page.getByTestId("sso-discovered");
    await expect(discovered).toContainText("Your organization uses Okta for single sign-on.");
    await discovered.getByRole("button", { name: "Continue with Okta" }).click();
    await expect(page).toHaveURL(/https:\/\/idp\.sso-login\.test\/auth/);
  });

  test("redirects password sign-in to the IdP for an enforced SSO domain", async ({ page }) => {
    await page.route(/\/api\/auth\/login$/, (route) =>
      route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({
          error: "SSO_REQUIRED",
          code: "SSO_REQUIRED",
          providerName: "Okta",
        }),
      }),
    );
    await page.route(/\/api\/auth\/saml\/discover\?/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          domain: "acme.example",
          sso: true,
          providerName: "Okta",
          enforced: true,
        }),
      }),
    );
    await page.route(/\/api\/auth\/saml\/login\?/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ redirectUrl: "https://idp.sso-login.test/auth" }),
      }),
    );
    await page.route("https://idp.sso-login.test/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<title>IdP</title>" }),
    );

    await page.goto("/en/login");
    await page.waitForLoadState("networkidle");
    const email = signInEmailField(page);
    await expect(email).toBeEditable();
    await email.fill("sso-user@acme.example");
    await email.blur();
    await expect(
      page.getByText("Your organization requires Okta for single sign-on."),
    ).toBeVisible();

    await page.getByPlaceholder("Enter password").fill("password");
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await expect(page).toHaveURL(/https:\/\/idp\.sso-login\.test\/auth/);
  });

  test.describe("authenticated", () => {
    test.beforeEach(async ({ page }) => {
      await loginAs(page);
    });

    test("creates an SSO connection from the empty state", async ({ page }) => {
      await ensureEmptySso(page);

      await page.getByRole("button", { name: "Configure SSO", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("Configure SAML SSO")).toBeVisible();

      await dialog.getByPlaceholder("e.g. Okta").fill("Okta");
      await dialog
        .getByPlaceholder("https://idp.example.com/sso")
        .fill("https://acme.okta.com/app/next-dashboard/sso/saml");
      await dialog
        .getByPlaceholder(/BEGIN CERTIFICATE/)
        .fill("MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA");
      await dialog
        .getByPlaceholder("acme.com, acme.co.uk")
        .fill("acme-e2e.example, acme-e2e.co.uk");
      await dialog.getByRole("button", { name: "Save connection", exact: true }).click();

      // Dialog closes and the connection renders.
      await expect(dialog).not.toBeVisible();
      await expect(page.getByText("Enabled").first()).toBeVisible();
      await expect(page.getByText("Certificate configured").first()).toBeVisible();
      await expect(page.getByText("acme-e2e.example", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("acme-e2e.co.uk", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("Pending verification").first()).toBeVisible();
      await expect(page.getByText("_nextdashboard-sso.acme-e2e.example")).toBeVisible();
      await expect(page.getByText(/nextdashboard-sso-verify=/).first()).toBeVisible();

      // Verify the first pending domain via the DNS check action (mock DNS result).
      let domainVerified = false;
      await page.route("**/api/auth/saml/domains/verify", async (route) => {
        const body = route.request().postDataJSON() as { domain?: string };
        domainVerified = true;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ domain: body.domain, verified: true }),
        });
      });
      await page.route("**/api/auth/saml/connections", async (route) => {
        if (route.request().method() !== "GET" || !domainVerified) {
          await route.fallback();
          return;
        }
        const res = await route.fetch();
        const data = (await res.json()) as {
          emailDomains: string[];
          verifiedEmailDomains: string[];
          verifications: Array<{ domain: string; verified: boolean }>;
        };
        data.verifiedEmailDomains = [data.emailDomains[0]];
        data.verifications = data.verifications.map((entry, index) =>
          index === 0 ? { ...entry, verified: true } : entry,
        );
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(data),
        });
      });
      await page.getByRole("button", { name: "Verify DNS", exact: true }).first().click();
      await expect(page.getByText("Verified").first()).toBeVisible();

      // SCIM provisioning panel: mint a per-workspace token and show it once.
      const scimCard = page.getByTestId("scim-settings-card");
      await expect(scimCard).toBeVisible();
      await expect(scimCard.getByText("SCIM disabled")).toBeVisible();
      await page.getByTestId("scim-token-action").click();
      await expect(scimCard.getByText(/^scim_/)).toBeVisible();
      await expect(scimCard.getByText("SCIM enabled")).toBeVisible();

      // The SP metadata card is tenant-scoped (admin operates on the default
      // workspace when their session carries no tenant claim).
      await expect(page.getByText(/metadata\?tenant=default/)).toBeVisible();
      await expect(page.getByText(/\/api\/auth\/saml\/acs/)).toBeVisible();
    });

    test("disables and re-enables SSO", async ({ page }) => {
      await ensureConfiguredSso(page);

      await page.getByRole("button", { name: "Disable SSO", exact: true }).click();
      await expect(page.getByText("Disabled").first()).toBeVisible();

      await page.getByRole("button", { name: "Enable SSO", exact: true }).click();
      await expect(page.getByText("Enabled").first()).toBeVisible();
    });

    test("removes the connection after confirmation", async ({ page }) => {
      await ensureConfiguredSso(page);

      await page.getByRole("button", { name: "Remove connection", exact: true }).click();
      // ConfirmProvider renders the Sora AlertDialog (role=alertdialog);
      // its confirm button defaults to common.confirm.
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByText("Remove SSO connection?")).toBeVisible();
      await dialog.getByRole("button", { name: "Confirm", exact: true }).click();

      await expect(page.getByText("No SSO connection")).toBeVisible();
    });
  });
});

/** Wait for client-side data to load (hydration + GET) before interacting. */
async function waitForSsoState(page: Page) {
  // Any settled state: empty, enabled, or DISABLED (a prior crashed run can
  // leave a connection behind with its enable switch off — the regex must
  // recognize it or the normalize-below helpers can never run).
  await expect(page.getByText(/No SSO connection|Enabled|Disabled/).first()).toBeVisible();
}

/** Guarantee the page shows the empty state, deleting any prior connection. */
async function ensureEmptySso(page: Page) {
  await page.goto("/en/sso");
  await waitForSsoState(page);
  const empty = page.getByText("No SSO connection");
  if (!(await empty.isVisible())) {
    // The Remove button exists in both the Enabled and Disabled card states.
    await page.getByRole("button", { name: "Remove connection", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(empty).toBeVisible();
  }
}

/** Guarantee a connection is configured AND enabled, creating one if needed. */
async function ensureConfiguredSso(page: Page) {
  await page.goto("/en/sso");
  await waitForSsoState(page);
  if (await page.getByText("Enabled").first().isVisible()) return;
  // A connection exists but is disabled (dirty local DB) — the card shows
  // Edit / Enable SSO / Remove connection and NO "Configure SSO" button, so
  // re-enable instead of trying to create a second connection.
  const enable = page.getByRole("button", { name: "Enable SSO", exact: true });
  if (await enable.isVisible()) {
    await enable.click();
    await expect(page.getByText("Enabled").first()).toBeVisible();
    return;
  }
  await page.getByRole("button", { name: "Configure SSO", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Configure SAML SSO")).toBeVisible();
  await dialog.getByPlaceholder("e.g. Okta").fill("Okta");
  await dialog
    .getByPlaceholder("https://idp.example.com/sso")
    .fill("https://acme.okta.com/app/next-dashboard/sso/saml");
  await dialog
    .getByPlaceholder(/BEGIN CERTIFICATE/)
    .fill("MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA");
  await dialog.getByPlaceholder("acme.com, acme.co.uk").fill("acme-e2e.example, acme-e2e.co.uk");
  await dialog.getByRole("button", { name: "Save connection", exact: true }).click();
  await expect(page.getByText("Enabled").first()).toBeVisible();
}
