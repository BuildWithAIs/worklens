import { test, expect, _electron as electron } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { mockServer, fixtureModel } from "../mock-server";

test("Soul, memory review and temporary chats through real IPC", async ({}, info) => {
  const dir = await mkdtemp(join(tmpdir(), "wl-personal-"));
  const server = await mockServer({
    reply: '[{"text":"Enjoys concise replies","refs":[1]}]',
  });
  const env: NodeJS.ProcessEnv = { ...process.env, WORKLENS_TEST_ROOT: dir };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const k of Object.keys(env))
    if (/(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|GITHUB_TOKEN|GH_TOKEN)$/.test(k))
      delete env[k];
  const app = await electron.launch({
    args: ["."],
    env: env as Record<string, string>,
  });
  try {
    const page = await app.firstWindow();
    await expect(page.locator(".sidebar")).toBeVisible();
    await app.evaluate(
      async (_, { url, model, main }) => {
        const vm = process.getBuiltinModule("node:vm");
        const { agents } = await vm.runInThisContext(
          `import(${JSON.stringify(main)})`,
          {
            importModuleDynamically:
              vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
          },
        );
        agents.modelRuntime.registerProvider("worklens-test", {
          api: "openai-completions",
          baseUrl: url,
          apiKey: "fixture",
          models: [model],
        });
        await agents.modelRuntime.refresh({ allowNetwork: false });
      },
      {
        url: server.url,
        model: fixtureModel,
        main: pathToFileURL(resolve("dist/main/index.js")).href,
      },
    );
    const click = async (name: string) =>
      page.getByRole("button", { name, exact: true }).click({ timeout: 5000 });
    await click("Settings");
    await click("Personalization");
    await page.locator(".personal-card").first().click();
    await page.locator(".personal-dialog input").fill("FixtureName");
    await page.locator(".personal-dialog textarea").fill("AlphaStyle");
    // Background work saves while the dialog is open; the draft still saves.
    await page.evaluate(async () => {
      const { revision } = await window.worklens.invoke("personal", undefined);
      await window.worklens.invoke("changeMemory", {
        revision,
        change: { action: "use", enabled: true },
      });
    });
    await click("Save");
    await expect(page.locator(".personal-dialog")).toHaveCount(0);
    // Steps open over the memory list, which stays open behind them.
    const list = page.locator(".personal-dialog:not(.personal-step)");
    const step = page.locator(".personal-step");
    await page.locator(".personal-card").last().click();
    await click("Add memory");
    await expect(list).toBeVisible();
    await step.locator("textarea").fill("TestPreference");
    await click("Save");
    await expect(step).toHaveCount(0);
    await expect(list).toContainText("TestPreference");
    await list.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(step).toContainText("TestPreference");
    await expect(list).toBeVisible();
    await step.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(step).toHaveCount(0);
    await expect(list).toContainText("TestPreference");
    await page.keyboard.press("Escape");
    await expect(page.locator(".personal-dialog")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("personalization.png") });
    // Background models are chosen here, not on the Models page.
    await click("Select models");
    await expect(
      page.getByRole("dialog", { name: "Background models" }),
    ).toContainText("Add model");
    await click("Done");
    await expect(page.locator(".personal-dialog")).toHaveCount(0);
    await click("Models");
    await expect(page.locator(".report-settings")).toHaveCount(0);
    await page.evaluate(() =>
      window.worklens.invoke("settings", {
        backgroundModels: [
          { provider: "worklens-test", model: "worklens-test" },
        ],
      }),
    );
    const send = async (
      text: string,
      conversationId?: string,
      withoutMemory = false,
    ) => {
      const view = await page.evaluate(
        (input) =>
          window.worklens.invoke("send", {
            ...input,
            requestId: crypto.randomUUID(),
            selection: {
              provider: "worklens-test",
              model: "worklens-test",
              thinking: "off",
            },
          }),
        { conversationId, text, withoutMemory },
      );
      await expect
        .poll(
          () =>
            page.evaluate(
              (id) =>
                window.worklens.invoke("view", { id }).then((v) => v.phase),
              view.id,
            ),
          { timeout: 10000 },
        )
        .toBe("completed");
      return view.id;
    };
    const id = await send("I prefer concise replies");
    expect(JSON.stringify(server.requests.at(-1))).toContain("AlphaStyle");
    expect(JSON.stringify(server.requests.at(-1))).toContain("TestPreference");
    await page.evaluate(async () =>
      window.worklens.invoke("changeMemory", {
        revision: (await window.worklens.invoke("personal", undefined))
          .revision,
        change: { action: "profile", name: "FixtureName", soul: "BetaStyle" },
      }),
    );
    await send("Again please", id);
    expect(JSON.stringify(server.requests.at(-1))).toContain("BetaStyle");
    expect(JSON.stringify(server.requests.at(-1))).not.toContain("AlphaStyle");
    await send("PrivateRequest", undefined, true);
    expect(JSON.stringify(server.requests.at(-1))).not.toContain("BetaStyle");
    await page.reload();
    await click("Settings");
    await click("Personalization");
    // Cards show only a status; the Soul itself opens in its dialog.
    await expect(page.locator(".personal-card").first()).not.toContainText(
      "BetaStyle",
    );
    await page.locator(".personal-card").first().click();
    await expect(page.locator(".personal-dialog textarea")).toHaveValue(
      "BetaStyle",
    );
    await page.keyboard.press("Escape");
    await expect(page.locator(".personal-dialog")).toHaveCount(0);
    await page.locator(".personal-card").last().click();
    await click("Organize with AI");
    await click("Start organizing");
    await expect(step).toContainText("Enjoys concise replies");
    expect(JSON.stringify(server.requests.at(-1))).not.toContain(
      "PrivateRequest",
    );
    await click("Save");
    await expect(step).toHaveCount(0);
    await expect(list).toContainText("Enjoys concise replies");
    const saved = await page.evaluate(() =>
      window.worklens.invoke("personal", undefined),
    );
    expect(saved.entries).toHaveLength(2);
    expect(saved.entries[1].sources).toEqual([id]);
    await page.keyboard.press("Escape");
    const auto = page.getByRole("switch", {
      name: "Organize new chats automatically",
    });
    await auto.click();
    await click("Turn on");
    await expect(auto).toBeChecked();
    await auto.click();
    await expect(auto).not.toBeChecked();
  } finally {
    await app.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
