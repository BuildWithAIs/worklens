import { Fragment, useState, useEffect, useRef, type ReactNode } from "react";
import {
  Brain,
  CircleAlert,
  Heart,
  Info,
  LoaderCircle,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { BackgroundModel } from "./ReportSettings";
import type { MemoryChanges } from "./memory-changes";
import { MemoryEditor, type MemoryEditorHandle } from "./MemoryEditor";
import { MemoryModelCard } from "./MemoryModelCard";
import { ProviderIcon } from "./ProviderIcon";
import {
  Item,
  ItemGroup,
  ItemContent,
  ItemTitle,
  ItemDescription,
} from "@/components/ui/item";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogHeader,
} from "@/components/ui/dialog";
import { languageTag, useAppTranslation } from "@/i18n";
import { formatElapsed } from "@/lib/overview-format";
import type {
  ProviderInfo,
  ReportSummaryModel,
  Settings,
  Personalization,
  MemoryChange,
} from "../../../../shared/contracts";
import { MEMORY_LIMIT, backgroundModel } from "../../../../shared/contracts";
import "./personalization.css";
/** What the dialog is for. */
type Panel = "profile" | "memory" | "auto";
/** Edits by AI wait for a yes. Typing is saved as it happens. */
type Proposal = { id: string; changes: MemoryChanges; before: string };
const api = window.worklens;
function Entry({
  title,
  hint,
  children,
}: {
  title: ReactNode;
  hint: string;
  children?: ReactNode;
}) {
  return (
    <Item size="sm" role="listitem" className="settings-entry">
      <ItemContent className="settings-entry-copy">
        <ItemTitle className="settings-entry-title">{title}</ItemTitle>
        <ItemDescription className="settings-entry-description">
          {hint}
        </ItemDescription>
      </ItemContent>
      {children}
    </Item>
  );
}
function Pattern({ memory = false }) {
  return (
    <svg
      aria-hidden="true"
      className="personal-pattern"
      viewBox="0 0 180 150"
      fill="none"
      stroke="currentColor"
    >
      {Array.from({ length: 16 }, (_, j) => (
        <ellipse
          key={j}
          cx="90"
          cy="75"
          rx={32 + j * 2}
          ry={55 - j * 1.4}
          transform={`rotate(${memory ? j * 9 : 30 + j * 2} ${memory ? 90 : 62 + j * 3} 75)`}
        />
      ))}
    </svg>
  );
}
export function PersonalizationSettings({
  settings,
  providers,
  models,
  saveSettings,
}: {
  settings: Settings;
  providers: ProviderInfo[];
  /** Opens the Models page, to turn on providers. */
  models: () => void;
  saveSettings: (patch: Partial<Settings>) => Promise<void>;
}) {
  const { t, language } = useAppTranslation();
  const [s, set] = useState<Personalization>();
  // The panel outlives `shown`, so its contents stay put while it fades out.
  const [panel, setPanel] = useState<Panel>("memory");
  const [shown, setShown] = useState(false);
  // The editor's text, and the same text as last loaded or saved.
  const [memory, showMemory] = useState({ base: "", clean: "", text: "" });
  // Saving runs behind typing, so it reads the latest text from here.
  const latest = useRef(memory);
  const setMemory = (patch: Partial<typeof memory>) => {
    latest.current = { ...latest.current, ...patch };
    showMemory(latest.current);
  };
  const saving = useRef<Promise<boolean>>(undefined);
  const [edited, setEdited] = useState(false);
  const [proposal, setProposal] = useState<Proposal>();
  const [organizing, setOrganizing] = useState(false);
  const [consenting, setConsenting] = useState(false);
  const [asking, setAsking] = useState<"discard" | "clear">();
  const [note, setNote] = useState("");
  // What an automatic update changed, until it was seen once.
  const [unseen, setUnseen] = useState<string>();
  const [name, setName] = useState(""),
    [text, setText] = useState("");
  const [profileClean, setProfileClean] = useState({ name: "", soul: "" });
  const savedProfile = useRef(profileClean);
  const typedProfile = useRef(profileClean);
  typedProfile.current = { name, soul: text };
  const soulInput = useRef<HTMLTextAreaElement>(null);
  const [busy, wait] = useState(false),
    [error, fail] = useState("");
  const choice = backgroundModel(settings);
  useEffect(() => {
    void api
      .invoke("personal", undefined)
      .then(set, () => fail(t("settings.personal.error")));
  }, [t]);
  const heading = useRef<HTMLHeadingElement>(null);
  const editor = useRef<MemoryEditorHandle>(null);
  // Keeps "Updated … ago" current while the page stays open.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, [s?.updated, shown]);
  const profileDirty = name !== profileClean.name || text !== profileClean.soul;
  const soulCleared = !text.trim() && !!profileClean.soul.trim();
  const profileWaiting =
    shown && panel === "profile" && profileDirty && !soulCleared;
  const autosaveProfile = useRef<() => Promise<boolean>>(undefined);
  useEffect(() => {
    if (!profileWaiting) return;
    const timer = setTimeout(() => void autosaveProfile.current?.(), 800);
    return () => clearTimeout(timer);
  }, [profileWaiting, name, text]);
  const autosave = useRef<() => Promise<boolean>>(undefined);
  const waiting =
    shown &&
    panel === "memory" &&
    !proposal &&
    !organizing &&
    memory.text !== memory.clean &&
    // An emptied editor is often about to be refilled; closing asks instead.
    !!memory.text.trim();
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => void autosave.current?.(), 800);
    return () => clearTimeout(timer);
  }, [waiting, memory.text]);
  if (!s) return <p role="status">{error}</p>;
  const state = s;
  function open(next?: Panel) {
    fail("");
    if (next) setPanel(next);
    setShown(!!next);
    void api.invoke("personal", undefined).then(set, () => {});
  }
  /** Opens the editor on the latest document; chats may have added to it. */
  async function openMemory() {
    const fresh = await api.invoke("personal", undefined).catch(() => state);
    set(fresh);
    fail("");
    setMemory({
      base: fresh.document,
      clean: fresh.document,
      text: fresh.document,
    });
    setProposal(undefined);
    setConsenting(false);
    setAsking(undefined);
    setEdited(false);
    setNote("");
    setUnseen(fresh.before ?? undefined);
    // Not retried: if memory just changed again, that has not been shown.
    if (typeof fresh.before === "string")
      void api
        .invoke("changeMemory", {
          revision: fresh.revision,
          change: { action: "seen" },
        })
        .then(set, () => {});
    setPanel("memory");
    setShown(true);
  }
  /** Closes the dialog once everything is saved, or asks what to do. */
  async function close() {
    if (organizing) return cancelOrganize();
    if (busy) return;
    if (panel === "memory") {
      const { base, text } = latest.current;
      if (proposal) return setAsking("discard");
      if (!text.trim() && base) return setAsking("clear");
      if (text.trim() && !(await saveTyping())) return setAsking("discard");
    }
    if (panel === "profile") {
      if (soulCleared) return setAsking("clear");
      if (!(await saveProfile())) return setAsking("discard");
    }
    open();
  }
  /** Escape closes what is in front of the text before it closes the dialog. */
  function back() {
    if (asking) keepEditing();
    else if (consenting && !busy) setConsenting(false);
    else void close();
  }
  function keepEditing() {
    setAsking(undefined);
    (panel === "profile" ? soulInput : editor).current?.focus();
  }
  const explain = (e: unknown) =>
    String(e).includes("MEMORY_CHANGED")
      ? t("settings.personal.changed")
      : String(e).includes("MEMORY_TIMEOUT")
        ? t("settings.personal.timedOut")
        : /MEMORY_(?:FAILED|MODELS|BUSY)/.test(String(e))
          ? t("settings.personal.organizeFailed")
          : String(e).includes("MEMORY_SENSITIVE")
            ? t("settings.personal.sensitive")
            : String(e).includes("MEMORY_DUPLICATE")
              ? t("settings.personal.duplicate")
              : String(e).includes("MEMORY_FULL")
                ? t("settings.personal.full")
                : t("settings.personal.error");
  async function run(fn: () => Promise<void>) {
    wait(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      if (String(e).includes("MEMORY_CANCELLED")) return;
      fail(explain(e));
    } finally {
      wait(false);
    }
  }
  /**
   * Background work (automatic organization, a temporary chat) also saves, so
   * the revision this page holds can go stale while a dialog is open. The
   * change is then retried on the latest one, keeping what was typed.
   */
  async function commit(change: MemoryChange) {
    let result: Personalization;
    try {
      result = await api.invoke("changeMemory", {
        revision: state.revision,
        change,
      });
    } catch (e) {
      if (!String(e).includes("MEMORY_CHANGED")) throw e;
      const fresh = await api.invoke("personal", undefined);
      set(fresh);
      result = await api.invoke("changeMemory", {
        revision: fresh.revision,
        change,
      });
    }
    set(result);
    return result;
  }
  function save(
    change: MemoryChange,
    done: (result: Personalization) => void = () => open(),
  ) {
    void run(async () => done(await commit(change)));
  }
  /** Saves what was typed, without getting in the way of typing more. */
  async function saveTyping(): Promise<boolean> {
    if (saving.current) await saving.current;
    const { base, clean, text } = latest.current;
    if (text === clean) return true;
    const job = (async () => {
      try {
        const { document, before } = await commit({
          action: "write",
          base,
          text,
          checkpoint: !edited || undefined,
        });
        setEdited(true);
        fail("");
        if (document !== text.trim() && latest.current.text === text) {
          // Something saved elsewhere was merged in; show it too.
          const merged = editor.current?.replace(document, before ?? undefined);
          const shown = merged?.text ?? document;
          setMemory({ base: document, clean: shown, text: shown });
          if (merged && typeof before === "string") {
            setUnseen(before);
            announce(merged.changes);
          }
        } else setMemory({ base: text.trim(), clean: text });
        return true;
      } catch (e) {
        fail(explain(e));
        return false;
      }
    })();
    saving.current = job;
    const saved = await job;
    saving.current = undefined;
    return saved;
  }
  autosave.current = saveTyping;
  async function saveProfile(): Promise<boolean> {
    if (saving.current) await saving.current;
    const typed = typedProfile.current;
    if (
      typed.name === savedProfile.current.name &&
      typed.soul === savedProfile.current.soul
    )
      return true;
    const job = commit({ action: "profile", ...typed }).then(
      () => {
        savedProfile.current = typed;
        setProfileClean(typed);
        setEdited(true);
        fail("");
        return true;
      },
      (e) => {
        fail(explain(e));
        return false;
      },
    );
    saving.current = job;
    const saved = await job;
    saving.current = undefined;
    return saved;
  }
  autosaveProfile.current = saveProfile;
  /** Has AI edit the text in the editor. Nothing is stored until accepted. */
  async function organize(model?: ReportSummaryModel) {
    if (latest.current.text.trim() && !(await saveTyping())) return;
    if (!model && !choice) {
      setConsenting(true);
      return;
    }
    setConsenting(false);
    setOrganizing(true);
    setNote("");
    void run(async () => {
      if (model) await saveSettings({ backgroundModels: [model] });
      const before = latest.current.text;
      const result = await api.invoke("organizeMemory", { document: before });
      const next =
        result.document === before
          ? undefined
          : editor.current?.replace(result.document, before);
      if (!next || next.text === before) {
        setNote(
          result.sampled
            ? t("settings.personal.nothingFound", { count: result.sampled })
            : t("settings.personal.noMessages"),
        );
        return;
      }
      setMemory({ text: next.text });
      setProposal({ id: result.id, changes: next.changes, before });
    }).finally(() => setOrganizing(false));
  }
  /** Puts back what the editor held before the proposed changes. */
  function rejectProposal() {
    if (!proposal) return;
    fail("");
    const text =
      editor.current?.replace(proposal.before).text ?? proposal.before;
    setMemory({ text });
    setProposal(undefined);
    editor.current?.focus();
  }
  /** Goes back to the text from before the automatic update. */
  function undoUpdate() {
    if (unseen === undefined) return;
    const { base } = latest.current;
    save(
      { action: "write", base, text: unseen, checkpoint: true },
      ({ document }) => {
        const text = editor.current?.replace(document).text ?? document;
        setMemory({ base: document, clean: text, text });
        setUnseen(undefined);
        setNote("");
        editor.current?.focus();
      },
    );
  }
  function cancelOrganize() {
    void api.invoke("cancelMemory", undefined).catch(() => {});
  }
  const dirty = memory.text !== memory.clean;
  function acceptProposal() {
    if (busy || !proposal) return;
    const { base, text } = latest.current;
    save(
      {
        action: "write",
        base,
        text,
        proposal: proposal.id,
        checkpoint: true,
      },
      ({ document }) => {
        const next =
          document === text.trim()
            ? text
            : (editor.current?.replace(document).text ?? document);
        editor.current?.clearMarks();
        setMemory({ base: document, clean: next, text: next });
        setProposal(undefined);
        setEdited(true);
        editor.current?.focus();
      },
    );
  }
  function profile() {
    setName(state.name);
    setText(state.soul);
    savedProfile.current = { name: state.name, soul: state.soul };
    setProfileClean(savedProfile.current);
    setEdited(false);
    setAsking(undefined);
    open("profile");
  }
  const titles = {
    profile: t("settings.personal.soul"),
    memory: t("settings.personal.memory"),
    auto: t("settings.personal.auto"),
  };
  const hints = {
    profile: t("settings.personal.profileHint"),
    memory: t("settings.personal.listHint"),
    auto: undefined,
  };
  const warning = error && (
    <p role="alert" className="text-destructive">
      {error}
    </p>
  );
  const noModels = !choice;
  // Chinese sentences run together; English ones need a space between them.
  const sentences = (...parts: (string | false | undefined)[]) =>
    parts.filter(Boolean).join(language === "zh" ? "" : " ");
  const needsModels = noModels && t("settings.personal.needsModels");
  const soulStatus =
    [
      s.name && t("settings.personal.callsYou", { name: s.name }),
      s.soul && t("settings.personal.styleSet"),
    ]
      .filter(Boolean)
      .join(" · ") || t("settings.personal.notSet");
  const modelName =
    choice &&
    (providers
      .find((p) => p.id === choice.provider)
      ?.models.find((e) => e.id === choice.model)?.name ??
      choice.model);
  const commands = [
    [
      "/remember",
      t("settings.personal.argPreference"),
      t("settings.personal.cmdRemember"),
    ],
    [
      "/temporary",
      t("settings.personal.argMessage"),
      t("settings.personal.cmdTemporary"),
    ],
  ];
  const elapsed =
    s.updated && formatElapsed(s.updated, now, languageTag(language));
  const updated =
    s.document && s.updated
      ? elapsed
        ? t("settings.personal.lastSaved", { time: elapsed })
        : t("settings.personal.justSaved")
      : undefined;
  const memoryStatus = [
    !s.document
      ? t("settings.personal.noMemories")
      : (updated ?? t("common.saved")),
    !s.use && t("settings.personal.notUsed"),
  ]
    .filter(Boolean)
    .join(" · ");
  const describe = ({ added, changed, removed }: MemoryChanges) =>
    [
      added && t("settings.personal.countAdded", { number: added }),
      changed && t("settings.personal.countChanged", { number: changed }),
      removed && t("settings.personal.countRemoved", { number: removed }),
    ]
      .filter(Boolean)
      .join(" · ");
  const announce = (changes: MemoryChanges) => {
    const summary = describe(changes);
    if (summary)
      setNote(t("settings.personal.autoChanged", { changes: summary }));
  };
  const saveStatus = (dirty: boolean, waiting: boolean) =>
    dirty
      ? waiting && !error
        ? t("settings.personal.saving")
        : t("settings.personal.unsaved")
      : edited
        ? t("common.saved")
        : t("settings.personal.autosaves");
  const status = organizing ? (
    <span className="sr-only">{t("settings.personal.busy")}</span>
  ) : proposal ? (
    describe(proposal.changes)
  ) : (
    saveStatus(dirty, waiting)
  );
  const manageModels = () => {
    void close();
    models();
  };
  const notice = (error || note) && (
    <div className="personal-notice" data-error={!!error || undefined}>
      {error ? <CircleAlert /> : <Info />}
      <p role={error ? "alert" : undefined} aria-live="polite">
        {error || note}
      </p>
      {(error === t("settings.personal.organizeFailed") ||
        error === t("settings.personal.timedOut")) && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            fail("");
            setConsenting(true);
          }}
        >
          {t("models.chooseModel")}
        </Button>
      )}
      {!error && unseen !== undefined && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={undoUpdate}
        >
          {t("settings.personal.undo")}
        </Button>
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t("common.close")}
        onClick={() => {
          fail("");
          setNote("");
        }}
      >
        <X />
      </Button>
    </div>
  );
  const over = memory.text.length > MEMORY_LIMIT * 0.9;
  const question = (
    <Fragment key="discard">
      <span role="status" data-ask>
        {asking === "clear"
          ? panel === "profile"
            ? t("settings.personal.clearSoulAsk")
            : t("settings.personal.clearAsk")
          : t("settings.personal.discardAsk")}
      </span>
      <Button variant="outline" autoFocus onClick={keepEditing}>
        {t("settings.personal.keepEditing")}
      </Button>
      <Button
        className="personal-discard"
        disabled={busy}
        onClick={() =>
          asking === "clear"
            ? save(
                panel === "profile"
                  ? { action: "profile", name, soul: "" }
                  : { action: "write", base: memory.base, text: "" },
              )
            : open()
        }
      >
        {asking === "clear"
          ? panel === "profile"
            ? t("settings.personal.clearSoul")
            : t("settings.personal.clear")
          : t("settings.personal.discard")}
      </Button>
    </Fragment>
  );
  const memoryView = (
    <>
      <MemoryEditor
        ref={editor}
        initial={memory.base}
        before={unseen}
        readOnly={busy || consenting}
        notice={notice}
        overlay={
          organizing ? (
            <div className="personal-loading">
              <LoaderCircle className="animate-spin motion-reduce:animate-none" />
              <span aria-hidden="true">{t("settings.personal.busy")}</span>
              <Button size="sm" variant="outline" onClick={cancelOrganize}>
                {t("common.cancel")}
              </Button>
            </div>
          ) : (
            consenting && (
              <MemoryModelCard
                settings={settings}
                providers={providers}
                current={choice}
                onStart={(model) => void organize(model)}
                onClose={() => setConsenting(false)}
                onManage={manageModels}
              />
            )
          )
        }
        onLoad={(clean, changes) => {
          setMemory({ clean, text: clean });
          announce(changes);
        }}
        onChange={(text) => {
          fail("");
          setNote("");
          setMemory({ text });
        }}
        onSave={() => {
          if (waiting) void saveTyping();
        }}
      />
      <DialogFooter className="personal-footer">
        {asking ? (
          question
        ) : (
          <Fragment key="main">
            <span role="status">
              {status}
              {over && (
                <small>
                  {t("settings.personal.chars", {
                    count: memory.text.length,
                    total: MEMORY_LIMIT,
                  })}
                </small>
              )}
            </span>
            {proposal ? (
              <Fragment key="proposal">
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={rejectProposal}
                >
                  {t("settings.personal.discard")}
                </Button>
                <Button disabled={busy} onClick={acceptProposal}>
                  {t("settings.personal.keep")}
                </Button>
              </Fragment>
            ) : (
              <Hint
                key="organize"
                content={
                  modelName &&
                  t("settings.personal.organizeHint", { model: modelName })
                }
              >
                <Button
                  variant="outline"
                  disabled={busy || consenting}
                  onClick={() => void organize()}
                >
                  <Sparkles />
                  {t("settings.personal.organize")}
                </Button>
              </Hint>
            )}
          </Fragment>
        )}
      </DialogFooter>
    </>
  );
  return (
    <div className="personal-settings">
      <div className="personal-pair">
        <button
          type="button"
          data-slot="personal-card"
          data-tone="soul"
          className="personal-card"
          onClick={profile}
        >
          <Pattern />
          <strong>
            <Heart />
            {t("settings.personal.soul")}
          </strong>
          <small>{t("settings.personal.style")}</small>
          <span className="personal-card-foot">
            <span data-empty={(!s.name && !s.soul) || undefined}>
              {soulStatus}
            </span>
            <span className="personal-card-action">{t("thread.edit")}</span>
          </span>
        </button>
        <button
          type="button"
          data-slot="personal-card"
          data-tone="memory"
          className="personal-card"
          onClick={() => void openMemory()}
        >
          <Pattern memory />
          <strong>
            <Brain />
            {t("settings.personal.memory")}
          </strong>
          <small>{t("settings.personal.about")}</small>
          <span className="personal-card-foot">
            <span data-empty={!s.document || undefined}>{memoryStatus}</span>
            <span className="personal-card-action">
              {t("settings.personal.manage")}
            </span>
          </span>
        </button>
      </div>
      <section className="settings-section">
        <h2 data-slot="settings-section-title" className="settings-group-bar">
          {t("settings.personal.scope")}
        </h2>
        <ItemGroup className="settings-list">
          <Entry
            title={t("settings.personal.use")}
            hint={t("settings.personal.useHint")}
          >
            <Switch
              disabled={busy}
              aria-label={t("settings.personal.use")}
              checked={s.use}
              onCheckedChange={(enabled) => save({ action: "use", enabled })}
            />
          </Entry>
          <Entry
            title={t("settings.personal.auto")}
            hint={sentences(
              t("settings.personal.autoHint"),
              !!s.lastRun &&
                (s.failed
                  ? t("settings.personal.failed")
                  : t("settings.personal.updated", {
                      time: new Date(s.lastRun).toLocaleDateString(),
                      tokens: s.tokens ?? 0,
                    })),
            )}
          >
            <Hint content={needsModels || undefined}>
              <span className="flex">
                <Switch
                  disabled={busy || noModels}
                  aria-label={t("settings.personal.auto")}
                  checked={s.automatic}
                  onCheckedChange={(enabled) =>
                    enabled
                      ? open("auto")
                      : save({ action: "automatic", enabled })
                  }
                />
              </span>
            </Hint>
          </Entry>
          <Entry
            title={t("settings.personal.models")}
            hint={t("settings.personal.modelHint")}
          >
            <BackgroundModel
              settings={settings}
              providers={providers}
              save={async (patch) => {
                await saveSettings(patch);
                // Clearing the model turns automatic updates off.
                await api.invoke("personal", undefined).then(set, () => {});
              }}
              onManageModels={models}
            />
          </Entry>
        </ItemGroup>
      </section>
      <section className="settings-section">
        <h2 data-slot="settings-section-title" className="settings-group-bar">
          {t("settings.personal.commandsTitle")}
        </h2>
        <ItemGroup className="settings-list personal-commands">
          {commands.map(([command, arg, hint]) => (
            <Entry
              key={command}
              title={
                <>
                  <code>{command}</code>
                  {arg && <span className="personal-arg">{arg}</span>}
                </>
              }
              hint={hint}
            />
          ))}
        </ItemGroup>
      </section>
      {!shown && warning}
      <Dialog
        open={shown}
        onOpenChange={(next, details) => {
          if (next) return;
          if (details.reason === "escape-key") back();
          else void close();
        }}
      >
        <DialogContent
          initialFocus={() =>
            (panel === "memory" && editor.current?.element()) || heading.current
          }
          className={
            panel === "memory"
              ? "personal-dialog personal-memory sm:max-w-xl"
              : "personal-dialog sm:max-w-lg"
          }
        >
          <DialogHeader className="personal-header">
            <div className="personal-heading">
              <DialogTitle ref={heading} tabIndex={-1} className="outline-none">
                {titles[panel]}
              </DialogTitle>
              {panel === "memory" && updated && (
                <time
                  className="personal-updated"
                  dateTime={new Date(s.updated!).toISOString()}
                  title={new Date(s.updated!).toLocaleString(
                    languageTag(language),
                  )}
                >
                  {updated}
                </time>
              )}
            </div>
            {hints[panel] && (
              <DialogDescription id="personal-memory-hint">
                {hints[panel]}
              </DialogDescription>
            )}
          </DialogHeader>
          {panel === "memory" && memoryView}
          {panel === "profile" && (
            <>
              <label className="personal-field">
                {t("settings.personal.name")}
                <Input
                  maxLength={80}
                  placeholder={t("settings.personal.namePlaceholder")}
                  value={name}
                  onChange={(e) => {
                    fail("");
                    setName(e.target.value);
                  }}
                />
              </label>
              <label className="personal-field">
                {t("settings.personal.style")}
                <Textarea
                  ref={soulInput}
                  rows={7}
                  maxLength={3000}
                  placeholder={t("settings.personal.example")}
                  value={text}
                  onChange={(e) => {
                    fail("");
                    setText(e.target.value);
                  }}
                />
                <small className="personal-count">
                  {t("settings.personal.chars", {
                    count: text.length,
                    total: 3000,
                  })}
                </small>
              </label>
            </>
          )}
          {panel === "auto" && (
            <>
              <p>{t("settings.personal.future")}</p>
              <div className="personal-models">
                <ProviderIcon provider={choice?.provider} />
                <span className="truncate">{modelName}</span>
              </div>
              <p className="personal-privacy">
                {sentences(
                  t("settings.personal.privacy"),
                  t("settings.personal.privacyDetail"),
                )}
              </p>
            </>
          )}
          {panel !== "memory" && (
            <>
              {warning}
              <DialogFooter className="personal-footer">
                {panel === "profile" ? (
                  asking ? (
                    question
                  ) : (
                    <Fragment key="profile">
                      <span role="status">
                        {saveStatus(profileDirty, profileWaiting)}
                      </span>
                      <Button onClick={() => void close()}>
                        {t("common.done")}
                      </Button>
                    </Fragment>
                  )
                ) : (
                  <>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => open()}
                    >
                      {t("common.cancel")}
                    </Button>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        save({ action: "automatic", enabled: true })
                      }
                    >
                      {t("settings.personal.on")}
                    </Button>
                  </>
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
