import { useState, useEffect, useRef, type ReactNode } from "react";
import {
  Heart,
  Brain,
  ChevronRight,
  Pencil,
  Sparkles,
  Plus,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup } from "@/components/ui/radio-group";
import { Radio } from "@base-ui/react/radio";
import { BackgroundModels } from "./ReportSettings";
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
import { useAppTranslation } from "@/i18n";
import type {
  ProviderInfo,
  Settings,
  Personalization,
  MemorySuggestion,
  PersonalMemory,
  MemoryChange,
} from "../../../../shared/contracts";
import "./personalization.css";
/** The main dialog: Soul, the memory list, or consent for automatic runs. */
type Panel = "profile" | "list" | "auto" | "models";
/** Steps that open over the memory list, which stays open behind them. */
type Step = "edit" | "remove" | "clear" | "history" | "review";
const api = window.worklens;
function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="personal-row">
      <div>{title}</div>
      {children}
    </div>
  );
}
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
/** A row of mutually exclusive choices that reads as one control. */
function Segments({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: [string, string][];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <RadioGroup
      aria-label={label}
      className="personal-segments"
      value={value}
      disabled={disabled}
      onValueChange={(next) => onChange(String(next))}
    >
      {options.map(([key, text]) => (
        <Radio.Root
          key={key}
          value={key}
          nativeButton
          render={
            <button
              type="button"
              data-slot="personal-segment"
              className="personal-segment"
            />
          }
        >
          {text}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
export function PersonalizationSettings({
  settings,
  providers,
  models,
  saveSettings,
  conversations,
}: {
  conversations: { id: string; title: string }[];
  settings: Settings;
  providers: ProviderInfo[];
  /** Opens the Models page, to turn on providers. */
  models: () => void;
  saveSettings: (patch: Partial<Settings>) => Promise<void>;
}) {
  const { t, language } = useAppTranslation();
  const [s, set] = useState<Personalization>();
  const [panel, show] = useState<Panel>();
  const [step, setStep] = useState<Step>();
  const [name, setName] = useState(""),
    [text, setText] = useState(""),
    [id, select] = useState<string>();
  const [days, range] = useState(7),
    [merge, setMerge] = useState(false),
    [items, suggest] = useState<MemorySuggestion[]>([]),
    [sample, count] = useState(0),
    [tokens, setTokens] = useState(0),
    [selected, choose] = useState<string[]>([]);
  const [busy, wait] = useState(false),
    [error, fail] = useState("");
  const choices =
    settings.backgroundModels ?? settings.reportSummary?.models ?? [];
  useEffect(() => {
    void api
      .invoke("personal", undefined)
      .then(set, () => fail(t("settings.personal.error")));
  }, [t]);
  const heading = useRef<HTMLHeadingElement>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (panel) heading.current?.focus();
  }, [panel]);
  useEffect(() => {
    if (step) stepHeading.current?.focus();
  }, [step]);
  if (!s) return <p role="status">{error}</p>;
  const state = s;
  function open(next?: Panel) {
    fail("");
    setStep(undefined);
    show(next);
    // Background organization may have added memories since the page loaded,
    // and changing background models can turn automatic organization off.
    if (next === "list" || panel === "models")
      void api.invoke("personal", undefined).then(set, () => {});
  }
  /** Opens a step over the memory list, or returns to the list. */
  function go(next?: Step) {
    fail("");
    setStep(next);
  }
  async function run(fn: () => Promise<void>) {
    wait(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      if (String(e).includes("MEMORY_CANCELLED")) return;
      fail(
        /MEMORY_(?:CHANGED|STALE)/.test(String(e))
          ? t("settings.personal.changed")
          : String(e).includes("MEMORY_SENSITIVE")
            ? t("settings.personal.sensitive")
            : String(e).includes("MEMORY_DUPLICATE")
              ? t("settings.personal.duplicate")
              : String(e).includes("MEMORY_FULL")
                ? t("settings.personal.full")
                : t("settings.personal.error"),
      );
    } finally {
      wait(false);
    }
  }
  /**
   * Background work (automatic organization, a temporary chat) also saves, so
   * the revision this page holds can go stale while a dialog is open. Changes
   * that stand on their own are retried on the latest revision, keeping the
   * draft; clearing or accepting suggestions depends on what was shown, so
   * those ask the person to check again.
   */
  function save(change: MemoryChange, done: () => void = () => open()) {
    void run(async () => {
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
        if (change.action === "clear" || change.action === "accept")
          throw Error("MEMORY_STALE");
        result = await api.invoke("changeMemory", {
          revision: fresh.revision,
          change,
        });
      }
      set(result);
      done();
    });
  }
  function organize() {
    void run(async () => {
      const result = await api.invoke("organizeMemory", {
        days,
        merge,
        revision: state.revision,
      });
      suggest(result.items);
      count(result.sampled);
      setTokens(result.tokens);
      choose(merge ? [] : result.items.map((e) => e.id));
      go("review");
    });
  }
  const organizing = busy && step === "history";
  function cancelOrganize() {
    void api.invoke("cancelMemory", undefined).catch(() => {});
  }
  function profile() {
    setName(state.name);
    setText(state.soul);
    open("profile");
  }
  const titles = {
    profile: t("settings.personal.soul"),
    list: t("settings.personal.memory"),
    auto: t("settings.personal.auto"),
    models: t("settings.personal.models"),
  };
  const stepTitles = {
    edit: id ? t("thread.edit") : t("settings.personal.add"),
    remove: t("settings.personal.remove"),
    clear: t("settings.personal.clear"),
    history: t("settings.personal.organizeTitle"),
    review: t("settings.personal.review"),
  };
  const source = (e: PersonalMemory) =>
    e.sources.length
      ? [
          t("settings.personal.source", { count: e.sources.length }),
          ...e.sources
            .map((id) => conversations.find((c) => c.id === id)?.title)
            .filter(Boolean)
            .slice(0, 3),
        ].join(" · ")
      : t("settings.personal.manual");
  const warning = error && (
    <p role="alert" className="text-destructive">
      {error}
    </p>
  );
  const noModels = !choices.length;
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
  const modelName = (m: (typeof choices)[number]) =>
    providers
      .find((p) => p.id === m.provider)
      ?.models.find((e) => e.id === m.model)?.name ?? m.model;
  const modelSummary = (
    <div className="personal-models">
      <span className="personal-models-label">
        {t("settings.personal.sentTo")}
      </span>
      <ul>
        {choices.map((m, i) => (
          <li key={`${m.provider}/${m.model}`}>
            <ProviderIcon provider={m.provider} />
            <span className="truncate">{modelName(m)}</span>
            {i > 0 && (
              <span className="personal-models-tag">
                {t("settings.personal.fallback")}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
  const commands = [
    [
      "/remember",
      t("settings.personal.argPreference"),
      t("settings.personal.cmdRemember"),
    ],
    ["/memory", "", t("settings.personal.cmdMemory")],
    [
      "/temporary",
      t("settings.personal.argMessage"),
      t("settings.personal.cmdTemporary"),
    ],
  ];
  const memoryStatus = [
    s.entries.length
      ? t("settings.personal.memoryCount", { count: s.entries.length })
      : t("settings.personal.noMemories"),
    !s.use && t("settings.personal.notUsed"),
  ]
    .filter(Boolean)
    .join(" · ");
  const privacy = (
    <>
      {modelSummary}
      <p className="personal-privacy">
        {step === "history" && merge
          ? t("settings.personal.mergePrivacy")
          : t("settings.personal.privacy")}
      </p>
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
          onClick={() => open("list")}
        >
          <Pattern memory />
          <strong>
            <Brain />
            {t("settings.personal.memory")}
          </strong>
          <small>{t("settings.personal.about")}</small>
          <span className="personal-card-foot">
            <span data-empty={!s.entries.length || undefined}>
              {memoryStatus}
            </span>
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
              needsModels,
            )}
          >
            <Switch
              disabled={busy || noModels}
              aria-label={t("settings.personal.auto")}
              checked={s.automatic}
              onCheckedChange={(enabled) =>
                enabled ? open("auto") : save({ action: "automatic", enabled })
              }
            />
          </Entry>
          <Entry
            title={t("settings.personal.models")}
            hint={t("settings.personal.modelHint")}
          >
            <Button
              variant="ghost"
              className="max-w-60"
              onClick={() => open("models")}
            >
              <span className="truncate">
                {choices[0]
                  ? modelName(choices[0])
                  : t("settings.personal.choose")}
              </span>
              <ChevronRight />
            </Button>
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
      {!panel && warning}
      <Dialog
        open={!!panel}
        onOpenChange={(v) => {
          if (!v && !busy) open();
        }}
      >
        <DialogContent className="personal-dialog sm:max-w-lg">
          <DialogHeader>
            <DialogTitle ref={heading} tabIndex={-1} className="outline-none">
              {panel && titles[panel]}
            </DialogTitle>
            {panel === "profile" && (
              <DialogDescription>
                {t("settings.personal.profileHint")}
              </DialogDescription>
            )}
            {panel === "models" && (
              <DialogDescription>
                {t("settings.report.modelsHint")}
              </DialogDescription>
            )}
            {panel === "list" && (
              <DialogDescription>
                {t("settings.personal.listHint")}
              </DialogDescription>
            )}
          </DialogHeader>
          {panel === "profile" && (
            <>
              <label className="personal-field">
                {t("settings.personal.name")}
                <Input
                  maxLength={80}
                  placeholder={t("settings.personal.namePlaceholder")}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="personal-field">
                {t("settings.personal.style")}
                <Textarea
                  rows={7}
                  maxLength={3000}
                  placeholder={t("settings.personal.example")}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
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
          {panel === "list" && (
            <div className="personal-memory-list">
              {!s.entries.length && (
                <p className="personal-memory-empty">
                  {t("settings.personal.empty")}
                </p>
              )}
              {s.entries.map((e) => (
                <Row key={e.id} title={e.text}>
                  <div className="flex">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t("thread.edit")}
                      onClick={() => {
                        select(e.id);
                        setText(e.text);
                        go("edit");
                      }}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t("common.delete")}
                      onClick={() => {
                        select(e.id);
                        setText(e.text);
                        go("remove");
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </Row>
              ))}
            </div>
          )}
          {panel === "models" && (
            <BackgroundModels
              modelsOnly
              settings={settings}
              providers={providers}
              save={saveSettings}
              onManageModels={() => {
                open();
                models();
              }}
            />
          )}
          {panel === "auto" && (
            <>
              <p>{t("settings.personal.future")}</p>
              {privacy}
            </>
          )}
          {panel && !step && warning}
          <DialogFooter>
            {panel === "list" ? (
              <>
                {!!s.entries.length && (
                  <Button
                    variant="ghost"
                    className="sm:mr-auto"
                    onClick={() => go("clear")}
                  >
                    {t("settings.personal.clear")}
                  </Button>
                )}
                <Button
                  variant="outline"
                  onClick={() => {
                    setMerge(false);
                    go("history");
                  }}
                >
                  <Sparkles />
                  {t("settings.personal.organize")}
                </Button>
                <Button
                  onClick={() => {
                    select(undefined);
                    setText("");
                    go("edit");
                  }}
                >
                  <Plus />
                  {t("settings.personal.add")}
                </Button>
              </>
            ) : panel === "models" ? (
              <Button onClick={() => open()}>{t("common.done")}</Button>
            ) : (
              <Button variant="outline" disabled={busy} onClick={() => open()}>
                {t("common.cancel")}
              </Button>
            )}
            {panel === "profile" && (
              <Button
                disabled={busy}
                onClick={() => save({ action: "profile", soul: text, name })}
              >
                {t("common.save")}
              </Button>
            )}
            {panel === "auto" && (
              <Button
                disabled={busy}
                onClick={() => save({ action: "automatic", enabled: true })}
              >
                {t("settings.personal.on")}
              </Button>
            )}
          </DialogFooter>
          {/* Rendered inside the list's dialog so it opens over it, and
              closing it returns to the list. */}
          <Dialog
            open={panel === "list" && !!step}
            onOpenChange={(v) => {
              if (v) return;
              if (organizing) cancelOrganize();
              else if (!busy) go();
            }}
          >
            <DialogContent
              className="personal-dialog personal-step sm:max-w-md"
              data-step={step}
            >
              <DialogHeader>
                <DialogTitle
                  ref={stepHeading}
                  tabIndex={-1}
                  className="outline-none"
                >
                  {step && stepTitles[step]}
                </DialogTitle>
                {step === "history" && (
                  <DialogDescription>
                    {t("settings.personal.historyHint")}
                  </DialogDescription>
                )}
              </DialogHeader>
              {step === "edit" && (
                <Textarea
                  aria-label={t("settings.personal.memory")}
                  maxLength={400}
                  rows={5}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              )}
              {(step === "clear" || step === "remove") && (
                <>
                  {step === "remove" && (
                    <blockquote className="personal-quote">{text}</blockquote>
                  )}
                  <p>{t("settings.personal.confirm")}</p>
                </>
              )}
              {step === "history" &&
                (noModels ? (
                  <p>{t("settings.personal.needsModels")}</p>
                ) : (
                  <>
                    <div className="personal-options">
                      {s.entries.length >= 2 && (
                        <Segments
                          label={t("settings.personal.sourceLabel")}
                          value={merge ? "memories" : "chats"}
                          disabled={busy}
                          options={[
                            ["chats", t("settings.personal.fromChats")],
                            ["memories", t("settings.personal.fromMemories")],
                          ]}
                          onChange={(v) => setMerge(v === "memories")}
                        />
                      )}
                      {merge ? (
                        <p>{t("settings.personal.mergeHint")}</p>
                      ) : (
                        <Segments
                          label={t("settings.personal.range")}
                          value={String(days)}
                          disabled={busy}
                          options={[7, 30, 0].map((d) => [
                            String(d),
                            d
                              ? t("settings.personal.days", { days: d })
                              : t("settings.personal.all"),
                          ])}
                          onChange={(v) => range(Number(v))}
                        />
                      )}
                    </div>
                    {privacy}
                  </>
                ))}
              {step === "review" && (
                <>
                  <p>
                    {merge
                      ? t("settings.personal.checked", {
                          count: sample,
                          tokens,
                        })
                      : t("settings.personal.sample", {
                          count: sample,
                          tokens,
                        })}
                  </p>
                  {!items.length &&
                    (merge
                      ? t("settings.personal.unique")
                      : t("settings.personal.none"))}
                  <div className="personal-suggestions">
                    {items.map((e) => (
                      <label
                        className="personal-suggestion"
                        data-slot="personal-suggestion"
                        key={e.id}
                      >
                        <Checkbox
                          checked={selected.includes(e.id)}
                          onCheckedChange={(checked) =>
                            choose(
                              checked
                                ? [...selected, e.id]
                                : selected.filter((k) => k !== e.id),
                            )
                          }
                        />
                        <span>
                          {e.replaces && (
                            <span className="personal-replaced">
                              {s.entries
                                .filter((o) => e.replaces?.includes(o.id))
                                .map((o) => (
                                  <s key={o.id}>{o.text}</s>
                                ))}
                              <small>{t("settings.personal.into")}</small>
                            </span>
                          )}
                          {e.text}
                          {!merge && (
                            <small className="personal-source">
                              {source(e)}
                            </small>
                          )}
                        </span>
                      </label>
                    ))}
                  </div>
                </>
              )}
              {step && warning}
              <DialogFooter>
                <Button
                  variant="outline"
                  disabled={busy && !organizing}
                  onClick={() => (organizing ? cancelOrganize() : go())}
                >
                  {step === "review" && !items.length
                    ? t("common.close")
                    : t("common.cancel")}
                </Button>
                {step === "edit" && (
                  <Button
                    disabled={busy || !text.trim()}
                    onClick={() =>
                      save({ action: "put", id, text }, () => go())
                    }
                  >
                    {t("common.save")}
                  </Button>
                )}
                {(step === "clear" || step === "remove") && (
                  <Button
                    variant="destructive"
                    disabled={busy}
                    onClick={() =>
                      save(
                        step === "clear"
                          ? { action: "clear" }
                          : { action: "delete", id: id! },
                        () => go(),
                      )
                    }
                  >
                    {t("common.delete")}
                  </Button>
                )}
                {step === "history" &&
                  (noModels ? (
                    <Button onClick={() => open("models")}>
                      {t("settings.personal.choose")}
                    </Button>
                  ) : (
                    <Button disabled={busy} onClick={organize}>
                      {busy
                        ? t("settings.personal.busy")
                        : t("settings.personal.start")}
                    </Button>
                  ))}
                {step === "review" && !!items.length && (
                  <Button
                    disabled={busy || !selected.length}
                    onClick={() =>
                      save({ action: "accept", ids: selected }, () => go())
                    }
                  >
                    {t("common.save")}
                  </Button>
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </DialogContent>
      </Dialog>
    </div>
  );
}
