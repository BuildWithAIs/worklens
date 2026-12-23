import { test, expect, _electron as electron } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { mockServer, fixtureModel } from "../mock-server";

test("Soul, memory review and temporary chats through real IPC", async ({}, info) => {
  const dir = await mkdtemp(join(tmpdir(), "wl-personal-"));
  const facts = '[{"text":"Enjoys concise replies","refs":[1]}]';
  const edits = {
    add: ["Enjoys **concise** replies"],
    update: [{ line: 3, text: "Uses pnpm" }],
  };
  const server = await mockServer({
    delayMs: 300,
    reply: (body) =>
      JSON.stringify(body).includes("You keep a person")
        ? JSON.stringify(edits)
        : facts,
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
    const soul = page.locator(".personal-dialog");
    await expect(soul.getByRole("status")).toHaveText("Saved");
    // Emptying Soul is confirmed first; other edits save on closing.
    await soul.locator("textarea").fill("");
    await click("Done");
    await expect(soul).toContainText("Clear Soul?");
    await page.screenshot({ path: info.outputPath("soul.png") });
    await click("Keep editing");
    await soul.locator("textarea").fill("AlphaStyle!");
    await click("Done");
    await expect(page.locator(".personal-dialog")).toHaveCount(0);
    expect(
      (await page.evaluate(() => window.worklens.invoke("personal", undefined)))
        .soul,
    ).toBe("AlphaStyle!");
    // Memory is one window holding one formatted text.
    const memory = page.locator(".personal-memory");
    const editor = memory.getByRole("textbox", { name: "Memory" });
    const status = memory.getByRole("status");
    const stored = () =>
      page.evaluate(() => window.worklens.invoke("personal", undefined));
    const openMemory = () => page.locator(".personal-card").last().click();
    await openMemory();
    await expect(editor).toBeFocused();
    await memory.evaluate((el) =>
      Promise.all(el.getAnimations().map((a) => a.finished)),
    );
    const size = await memory.boundingBox();
    const oneSteadyWindow = async () => {
      await expect(page.getByRole("dialog")).toHaveCount(1);
      expect(await memory.boundingBox()).toEqual(size);
    };
    // Formatting, new paragraphs, line breaks and blank lines all last.
    await click("Heading");
    await page.keyboard.type("Work");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Plain ");
    await click("Bold");
    await page.keyboard.type("strong");
    await click("Bold");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("same paragraph");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("After a blank line");
    await page.keyboard.press("Enter");
    await click("Bulleted list");
    await page.keyboard.type("Item");
    const html = await editor.innerHTML();
    // Typing is saved by itself.
    await expect(status).toHaveText("Saved");
    expect((await stored()).document).toContain("## Work");
    expect((await stored()).document).toContain("**strong**");
    await oneSteadyWindow();
    await page.screenshot({ path: info.outputPath("memory-editor.png") });
    await page.keyboard.press("Escape");
    await expect(memory).toHaveCount(0);
    await openMemory();
    const plain = (value: string) =>
      value.replace(/ class="[^"]*"| data-placeholder="[^"]*"/g, "");
    expect(plain(await editor.innerHTML())).toBe(plain(html));
    await expect(memory.locator("time")).toHaveText("Updated just now");
    const title = await memory.getByRole("heading").first().boundingBox();
    const time = await memory.locator("time").boundingBox();
    expect(time!.x).toBeGreaterThan(title!.x + title!.width);
    // Closing saves what was just typed.
    await editor.fill("Changed");
    await page.keyboard.press("Escape");
    await expect(memory).toHaveCount(0);
    expect((await stored()).document).toContain("Changed");
    // Text that can't be saved says why, above it, and closing asks.
    await openMemory();
    await expect(editor).toHaveText("Changed");
    await editor.fill("password: hunter22");
    await expect(memory.getByRole("alert")).toContainText("sensitive");
    await expect(status).toHaveText("Not saved");
    await page.screenshot({ path: info.outputPath("memory-error.png") });
    await page.keyboard.press("Escape");
    await expect(memory).toContainText("Discard unsaved changes?");
    await click("Keep editing");
    // Emptying is not saved until it is confirmed.
    await editor.fill("");
    await page.keyboard.press("Escape");
    await expect(memory).toContainText("Clear all memory?");
    expect((await stored()).document).toContain("Changed");
    await click("Clear memory");
    await expect(memory).toHaveCount(0);
    expect((await stored()).document).toBe("");
    // Long text scrolls inside the window.
    await openMemory();
    await editor.fill(
      Array.from({ length: 40 }, (_, i) => `Filler ${i}`).join("\n"),
    );
    expect(
      await memory
        .locator(".personal-editor")
        .evaluate((el) => el.scrollHeight > el.clientHeight),
    ).toBe(true);
    await oneSteadyWindow();
    await editor.fill("TestPreference");
    await click("Heading");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Uses npm");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("on a second line");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("After a gap");
    await expect(status).toHaveText("Saved");
    await expect.poll(async () => (await stored()).document).toContain("gap");
    const original = (await stored()).document;
    await page.keyboard.press("Escape");
    await expect(page.locator(".personal-dialog")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("personalization.png") });
    // The background model is chosen here, not on the Models page.
    await expect(
      page.getByRole("button", { name: "Choose model" }),
    ).toBeVisible();
    await click("Models");
    await expect(page.locator(".report-settings")).toHaveCount(0);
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
    await page.evaluate(() =>
      window.worklens.invoke("settings", {
        defaults: {
          provider: "worklens-test",
          model: "worklens-test",
          thinking: "off",
        },
      }),
    );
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
    await openMemory();
    await click("Organize with AI");
    // Without a background model yet, the chat's model is offered.
    const card = memory.locator(".personal-setup");
    const start = card.getByRole("button", { name: "Start organizing" });
    await expect(
      card.getByRole("button", { name: "Choose model" }),
    ).toContainText("本地测试模型");
    await expect(start).toBeEnabled();
    // The card's own close button leaves the window open.
    await card.getByRole("button", { name: "Cancel" }).click();
    await expect(card).toHaveCount(0);
    await click("Organize with AI");
    await expect(start).toBeFocused();
    await page.screenshot({ path: info.outputPath("memory-consent.png") });
    await oneSteadyWindow();
    await start.click();
    // Progress and its Cancel button sit together over the text.
    await memory
      .locator(".personal-loading")
      .getByRole("button", { name: "Cancel" })
      .click();
    await expect(memory.locator(".personal-loading")).toHaveCount(0);
    // With a model chosen, organizing starts right away.
    await click("Organize with AI");
    await expect(memory.locator(".personal-loading svg")).toBeVisible();
    await page.screenshot({ path: info.outputPath("memory-loading.png") });
    // Edits appear in the editor, marked; nothing is stored until they are kept.
    await expect(status).toHaveText("1 added · 1 changed");
    await expect(memory.locator(".personal-loading")).toHaveCount(0);
    await expect(editor.locator('[data-change="added"]')).toHaveText(
      "Enjoys concise replies",
    );
    await expect(editor.locator('[data-change="changed"]')).toContainText(
      "Uses pnpm",
    );
    await expect(editor.locator("del")).toContainText("Uses npm");
    expect(JSON.stringify(server.requests.at(-2))).not.toContain(
      "PrivateRequest",
    );
    expect((await stored()).document).toBe(original);
    await page.screenshot({ path: info.outputPath("memory-proposal.png") });
    await click("Discard");
    await expect(editor.locator("[data-change], del")).toHaveCount(0);
    await expect(status).toHaveText("Changes save automatically");
    await click("Organize with AI");
    await expect(status).toContainText("1 added");
    await oneSteadyWindow();
    await click("Keep changes");
    await expect(status).toHaveText("Saved");
    await expect(editor.locator("[data-change], del")).toHaveCount(0);
    // Only the named line and the addition differ; line breaks are kept.
    expect((await stored()).document).toBe(
      original.replace("Uses npm", "Uses pnpm") +
        "\n\n- Enjoys **concise** replies",
    );
    await page.keyboard.press("Escape");
    await expect(memory).toHaveCount(0);
    // An automatic update is marked the next time, and can be undone.
    const kept = (await stored()).document;
    await app.evaluate(
      async (_, main) => {
        const vm = process.getBuiltinModule("node:vm");
        const { agents } = await vm.runInThisContext(
          `import(${JSON.stringify(main)})`,
          {
            importModuleDynamically:
              vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
          },
        );
        await agents.memory.update(undefined, (s: any) => {
          s.previous = s.document;
          s.document += "\n- Added overnight";
          s.before = s.previous;
          s.updated = Date.now() - 86400000;
          s.lastRun = Date.now();
        });
      },
      pathToFileURL(resolve("dist/main/index.js")).href,
    );
    // Saved from a chat since; undoing the update keeps it.
    await page.evaluate(async () => {
      const { revision } = await window.worklens.invoke("personal", undefined);
      await window.worklens.invoke("changeMemory", {
        revision,
        change: { action: "put", text: "From a chat" },
      });
    });
    await openMemory();
    await expect(memory.locator(".personal-notice")).toContainText(
      "Updated automatically: 1 added.",
    );
    await expect(editor.locator('[data-change="added"]')).toHaveText(
      "Added overnight",
    );
    await page.screenshot({ path: info.outputPath("memory-auto.png") });
    await click("Undo");
    await expect(editor).not.toContainText("Added overnight");
    await expect
      .poll(async () => (await stored()).document)
      .toBe(`${kept}\n- From a chat`);
    await page.keyboard.press("Escape");
    await expect(memory).toHaveCount(0);
    await openMemory();
    await expect(editor).toContainText("From a chat");
    await expect(memory.locator(".personal-notice")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(memory).toHaveCount(0);
    const auto = page.getByRole("switch", {
      name: "Update memory automatically",
    });
    await auto.click();
    await click("Turn on");
    await expect(auto).toBeChecked();
    await auto.click();
    await expect(auto).not.toBeChecked();
    // Clearing the model goes back to the first state and stops updates.
    await auto.click();
    await click("Turn on");
    await expect(auto).toBeChecked();
    const clear = page.getByRole("button", {
      name: "Clear model",
      exact: true,
    });
    await expect(clear).toBeVisible();
    await page.screenshot({ path: info.outputPath("model-clear.png") });
    // Clearing changes this row only; nothing on the page moves.
    const rows = () =>
      page.locator(".settings-entry").evaluateAll((all) =>
        all.map((row) => {
          const { top, height } = row.getBoundingClientRect();
          return [top, height];
        }),
      );
    const before = await rows();
    await clear.click();
    await expect(clear).toHaveCount(0);
    const chooser = page.getByRole("button", { name: "Choose model" });
    await expect(chooser).toHaveText("Choose model");
    await expect(auto).not.toBeChecked();
    await expect(auto).toBeDisabled();
    await expect(chooser).toBeFocused();
    expect(await rows()).toEqual(before);
    await page.screenshot({
      path: info.outputPath("model-cleared.png"),
      animations: "disabled",
    });
    await chooser.click();
    await expect(
      page.getByRole("textbox", { name: "Search models" }),
    ).toBeVisible();
    await expect(clear).toHaveCount(0);
    await page.keyboard.press("Escape");
  } finally {
    await app.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
