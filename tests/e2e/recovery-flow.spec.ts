import { expect, test } from "@playwright/test";

test("complete Lost -> Found -> Match -> Notification -> Verify -> Approve -> Recover flow", async ({
  page,
}) => {
  const uniqueSuffix = Date.now().toString().slice(-5);
  const itemLost = `Sony Headphones E2E ${uniqueSuffix}`;
  const itemFound = `Sony Wireless Headphones E2E ${uniqueSuffix}`;
  const secretClue = `Silver dragon sticker inside right cup ${uniqueSuffix}`;

  // 1. Homepage renders primary actions
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: /Lost something\? Let AI find the connection/i })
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
  // Ensure privateCharacteristics is NOT leaked on matches page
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
