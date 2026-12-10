import { expect, test } from "@playwright/test";

test("complete Lost -> Found -> Match -> Notification -> Verify -> Approve -> Recover flow", async ({
  page,
}) => {
  const uniqueSuffix = Date.now().toString().slice(-5);
  const itemLost = `Sony Headphones E2E ${uniqueSuffix}`;
  const itemFound = `Sony Wireless Headphones E2E ${uniqueSuffix}`;
  const secretClue = `Silver dragon sticker inside right cup ${uniqueSuffix}; braided red cord`;

  // 1. Homepage renders primary actions and hero
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: /Lost doesn't mean gone/i })
  ).toBeVisible();
  await expect(page.getByRole("link", { name: /I Lost Something/i })).toBeVisible();
  await expect(page.getByRole("link", { name: /I Found Something/i })).toBeVisible();

  // 2. Sign in as Sarah (Lost item owner)
  await page.goto("/auth");
  await page.getByRole("button", { name: /Sarah Chen/i }).click();
  await page.waitForURL("**/reports");

  // 3. Submit a lost report (no photograph)
  await page.goto("/report/lost");
  await page.getByLabel(/Item name/i).fill(itemLost);
  await page.getByLabel(/Category/i).selectOption("electronics");
  await page.getByLabel(/Primary color/i).fill("Black");
  await page.getByLabel(/Brand/i).fill("Sony");
  await page.getByLabel(/Last known location/i).fill("Main Library 2nd Floor");
  await page
    .getByLabel(/Public description/i)
    .fill("Black Sony over-ear wireless headphones in matte gray case left at Main Library");
  await page
    .getByLabel(/Additional identifying information/i)
    .fill(secretClue);
  await page.getByRole("button", { name: /Submit Lost Report/i }).click();
  await expect(page.getByRole("heading", { name: /Lost Item Reported/i })).toBeVisible();

  // 4. Switch to Alex (Finder) and submit a corresponding found report
  await page.goto("/auth");
  await page.getByRole("button", { name: /Alex Rivera/i }).click();
  await page.waitForURL("**/reports");

  await page.goto("/report/found");
  await page.getByLabel(/Item name/i).fill(itemFound);
  await page.getByLabel(/Category/i).selectOption("electronics");
  await page.getByLabel(/Primary color/i).fill("Black");
  await page.getByLabel(/Brand/i).fill("Sony");
  await page.getByLabel(/Location found/i).fill("Main Library 2nd Floor");
  await page
    .getByLabel(/Public description/i)
    .fill("Found black Sony over-ear wireless headphones inside gray travel case");
  await page
    .getByLabel(/Private distinguishing characteristics/i)
    .fill(secretClue);
  await page
    .getByLabel(/Safe collection or handover instructions/i)
    .fill("Collect at Library Security Desk Room 101");
  await page.getByRole("button", { name: /Submit Found Report/i }).click();

  await expect(page.getByRole("heading", { name: /Found Item Reported/i })).toBeVisible();
  await expect(page.getByText(/1 potential match found/i)).toBeVisible();

  // 5. Switch back to Sarah, verify notification & match privacy, then verify ownership
  await page.goto("/auth");
  await page.getByRole("button", { name: /Sarah Chen/i }).click();
  await page.waitForURL("**/reports");

  await page.goto("/notifications");
  await expect(page.getByText(/Potential Match Identified/i).first()).toBeVisible();

  await page.goto("/matches");
  await expect(page.getByText(itemFound).first()).toBeVisible();
  await expect(page.getByText(/Library Security Desk Room 101/)).toHaveCount(0);

  await page
    .getByRole("button", { name: /Claim & Verify Ownership/i })
    .first()
    .click();
  await page.waitForURL("**/verify/**");

  const textareas = page.locator("form textarea");
  await expect(textareas.first()).toBeVisible();
  const count = await textareas.count();
  for (let i = 0; i < count; i += 1) {
    await textareas
      .nth(i)
      .fill(`${secretClue} at Main Library 2nd Floor`);
  }
  await page.getByRole("button", { name: /Submit Verification/i }).click();
  await expect(
    page.getByRole("heading", { name: /Verification Submitted for Finder Review/i })
  ).toBeVisible();

  // 6. Switch to Alex, approve claim, and mark item recovered
  await page.goto("/auth");
  await page.getByRole("button", { name: /Alex Rivera/i }).click();
  await page.waitForURL("**/reports");

  await page.goto("/claims");
  await expect(page.getByText(itemFound).first()).toBeVisible();
  await page.getByRole("button", { name: /Approve Claim/i }).first().click();
  await expect(
    page.getByRole("button", { name: /Mark Item Recovered/i }).first()
  ).toBeVisible();

  await page
    .getByRole("button", { name: /Mark Item Recovered/i })
    .first()
    .click();
  await expect(page.getByText(/Recovered/i).first()).toBeVisible();

  // 7. Verify Agent Activity timeline reflects real backend events
  await page.goto("/agents");
  await expect(page.getByText("ItemIntelligenceAgent").first()).toBeVisible();
  await expect(page.getByText("MatchDetectiveAgent").first()).toBeVisible();
  await expect(page.getByText("OwnershipVerificationAgent").first()).toBeVisible();
  await expect(page.getByText("RecoveryCoordinatorAgent").first()).toBeVisible();
});

test("My Reports search, edit, accessible delete dialog, and mobile/keyboard accessibility", async ({
  page,
}) => {
  const uniqueSuffix = Date.now().toString().slice(-4);
  const itemName = `Blue Umbrella E2E ${uniqueSuffix}`;
  const updatedName = `Navy Umbrella E2E ${uniqueSuffix}`;

  // Mobile viewport check on homepage (no horizontal overflow)
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth
  );
  expect(hasOverflow).toBe(false);

  // Keyboard Tab reaches skip link first
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: /Skip to main content/i })).toBeFocused();

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/auth");
  await page.getByRole("button", { name: /Sarah Chen/i }).click();
  await page.waitForURL("**/reports");

  // Create a standalone lost report to edit & delete
  await page.goto("/report/lost");
  await page.getByLabel(/Item name/i).fill(itemName);
  await page.getByLabel(/Category/i).selectOption("other");
  await page.getByLabel(/Primary color/i).fill("Blue");
  await page.getByLabel(/Last known location/i).fill("Science Building");
  await page
    .getByLabel(/Public description/i)
    .fill("Foldable blue compact umbrella left near Science Building entrance");
  await page.getByRole("button", { name: /Submit Lost Report/i }).click();
  await expect(page.getByRole("heading", { name: /Lost Item Reported/i })).toBeVisible();

  // Search and edit in My Reports
  await page.goto("/reports");
  await page.getByLabel(/Search reports/i).fill(itemName);
  await expect(page.getByRole("heading", { name: itemName })).toBeVisible();

  await page.getByRole("button", { name: /^Edit$/i }).first().click();
  const editDialog = page.locator("dialog[open]");
  await expect(editDialog).toBeVisible();
  await editDialog.getByLabel(/Item name/i).fill(updatedName);
  await editDialog.getByRole("button", { name: /Save Changes/i }).click();
  await expect(editDialog).toBeHidden();

  await page.getByLabel(/Search reports/i).fill(updatedName);
  await expect(page.getByRole("heading", { name: updatedName })).toBeVisible();

  // Accessible Delete confirmation dialog
  await page.getByRole("button", { name: /^Delete$/i }).first().click();
  const deleteDialog = page.locator("dialog[open]");
  await expect(deleteDialog).toBeVisible();
  await expect(deleteDialog.getByText(updatedName)).toBeVisible();
  await deleteDialog.getByRole("button", { name: /Delete Report/i }).click();
  await expect(deleteDialog).toBeHidden();
  await expect(page.getByRole("heading", { name: updatedName })).toHaveCount(0);
});
