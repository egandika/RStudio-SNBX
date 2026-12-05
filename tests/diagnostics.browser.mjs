// Real-browser audit, included in test:browser:ci. Optional environment overrides support system Chromium.
import assert from "node:assert/strict";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE,
  args: [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--use-gl=angle",
    "--use-angle=swiftshader",
  ],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(process.env.SBOX_BROWSER_URL ?? "http://127.0.0.1:4173");
  await page
    .getByRole("button", { name: "CoinManager Script", exact: true })
    .dblclick();
  const input = page.locator(".monaco-editor textarea").first();
  await input.waitFor();
  // The actual shipped CoinManager must pass before replacing its source.
  await page.getByRole("status").filter({hasText:"Luau: pass"}).waitFor({timeout:20000});
  assert.equal(await page.locator(".squiggly-error").count(),0);
  async function replace(source) {
    await input.focus();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText(source);
  }
  await replace('--!strict\nlocal x: number = "bad"\nprint(x)');
  await page
    .getByRole("status")
    .filter({ hasText: "Luau: fail" })
    .waitFor({ timeout: 20000 });
  await page.locator(".squiggly-error").first().waitFor({timeout:20000});
  await replace("--!strict\nlocal x: number = 3\nprint(x)");
  await page
    .getByRole("status")
    .filter({ hasText: "Luau: pass" })
    .waitFor({ timeout: 20000 });
  assert.equal(await page.locator(".squiggly-error").count(), 0);
  await replace('local part=Instance.new("Part")\npart.Position="bad"');
  await page.locator(".squiggly-error").first().waitFor({timeout:20000});
  await page.getByRole("status").filter({hasText:"Luau: fail"}).waitFor({timeout:20000});
  // Fast successive edits must not leave the obsolete invalid-source markers.
  await replace('--!strict\nlocal x: number = "obsolete"\nprint(x)');
  await replace('print("latest source")');
  await page
    .getByRole("status")
    .filter({ hasText: "Luau: pass" })
    .waitFor({ timeout: 20000 });
  assert.equal(await page.locator(".squiggly-error").count(), 0);
  assert.ok(
    (await page.getByRole("status").allTextContents()).some((x) =>
      x.includes("pinned Roblox API"),
    ),
  );
  assert.deepEqual(errors, []);
  console.log(
    "Browser diagnostics audit passed: real native fail/pass, Monaco markers, rapid correction, scope banner, no page errors.",
  );
} finally {
  await browser.close();
}
