import { compareModels } from "../../../../shared/model-catalog";
import { PersonalizationSettings } from "./PersonalizationSettings";
import { UserRound } from "lucide-react";
import { settingsFailure } from "./settings-notification";
import { DisconnectConfirmation } from "./DisconnectConfirmation";
import { toast } from "@/components/ui/toast";
import { BackgroundEffect } from "./BackgroundEffect";
import { BackgroundPreferences } from "./BackgroundPreferences";
import {
  ConnectorSettingsTabs,
  type ConnectionTab,
} from "./ConnectorSettingsTabs";
import { CodeModeSetting } from "./CodeModeSetting";
import { NetworkProxySetting } from "./NetworkProxySetting";
import { SkillsSettings } from "./skills/SkillsSettings";
import { Hint } from "@/components/ui/tooltip";
import { ProviderIcon } from "./ProviderIcon";
import { useCallback, useState } from "react";
import {
  ArrowLeft,
  Plug,
  Box,
  ArrowUpRight,
  Info,
  Globe,
  LoaderCircle,
  Plus,
  RefreshCw,
  Settings2,
  ScrollText,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import {
  Item,
  ItemGroup,
  ItemContent,
  ItemTitle,
  ItemDescription,
  ItemActions,
} from "@/components/ui/item";
import { Badge } from "@/components/ui/badge";
import { SearchInput } from "./SearchInput";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Accordion,
  AccordionItem,
  AccordionContent,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { ProviderDialog } from "./ProviderDialog";
import { ModelManagementDialog } from "./ModelManagementDialog";

import { systemText } from "@/lib/system-text";
import { languageTag, useAppTranslation } from "@/i18n";
import type {
  Bootstrap,
  NetworkStatus,
  McpSnapshot,
  ProviderInfo,
  Settings,
  ConversationView,
} from "../../../../shared/contracts";
import "./settings.css";

export type SettingsSection =
  | "personal"
  | "general"
  | "providers"
  | "models"
  | "connections"
  | "skills";
type Props = {
  networkStatus?: NetworkStatus;
  onNetworkWarningSeen?: () => void;
  conversation?: ConversationView;
  onConsentChange?: (view: ConversationView) => void;
  data: Bootstrap;
  initialSection?: SettingsSection;
  onMcpChange: (snapshot: McpSnapshot) => void;
  save: (patch: Partial<Settings>) => Promise<void>;
  refresh: () => Promise<Bootstrap>;
  onBack: () => void;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
};
const api = window.worklens;
export function SettingsPage({
  networkStatus,
  onNetworkWarningSeen,
  conversation,
  onConsentChange,
  data,
  initialSection = "general",
  save,
  onMcpChange,
  refresh,
  onBack,
  onError,
  onSuccess,
}: Props) {
  const { t, i18n, language } = useAppTranslation();
  const [backgroundPreview, setBackgroundPreview] = useState<number | null>(
    null,
  );
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [connectionTab, setConnectionTab] = useState<ConnectionTab>("builtin");
  const [query, setQuery] = useState("");
  const [providerScope, setProviderScope] = useState("all");
  const [modelQuery, setModelQuery] = useState("");
  const [modelCapability, setModelCapability] = useState("all");
  const [manageModels, setManageModels] = useState<ProviderInfo>();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [connect, setConnect] = useState<ProviderInfo>();
  const [remove, setRemove] = useState<
    ProviderInfo & { disconnect: () => Promise<void> }
  >();
  const [removing, setRemoving] = useState(false);
  const [refreshing, setRefreshing] = useState<string>();
  const [testing, setTesting] = useState<Set<string>>(new Set());
  // Last result per model for this visit; details stay in the toast.
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; duration?: number }>
  >({});
  const hiddenModels = new Set(data.settings.hiddenModels ?? []);
  const providerFailure = useCallback(
    (message: string, action: "login" | "save" | "browser") => {
      toast.add(
        settingsFailure(
          t(`settingsFeedback.${action}Failed`, {
            service: connect?.name ?? "",
          }),
          message,
          language,
        ),
      );
    },
    [connect?.name, t, language],
  );
  function openConnect(provider: ProviderInfo) {
    setConnect(provider);
  }
  function goToProviders(provider?: ProviderInfo) {
    setQuery(provider?.name ?? "");
    setProviderScope("all");
    setSection("providers");
  }
  async function refreshProvider() {
    if (refreshing) return;
    setRefreshing("all");
    try {
      await refresh();
      onSuccess(t("settings.providersRefreshed"));
    } catch (error) {
      toast.add(
        settingsFailure(
          t("settingsFeedback.refreshFailed", {
            service: t("settings.providers"),
          }),
          String(error),
          language,
        ),
      );
    } finally {
      setRefreshing(undefined);
    }
  }
  async function testModel(
    provider: ProviderInfo,
    model: ProviderInfo["models"][number],
  ) {
    const key = provider.id + "/" + model.id;
    setTesting((prev) => new Set(prev).add(key));
    setTestResults(({ [key]: _, ...rest }) => rest);
    const started = performance.now();
    try {
      await api.invoke("test", {
        provider: provider.id,
        model: model.id,
        thinking: model.levels.includes("medium") ? "medium" : model.levels[0],
      });
      const duration = performance.now() - started;
      setTestResults((prev) => ({ ...prev, [key]: { ok: true, duration } }));
      onSuccess(t("settingsFeedback.modelConnected", { service: model.name }));
    } catch (e) {
      setTestResults((prev) => ({ ...prev, [key]: { ok: false } }));
      toast.add(
        settingsFailure(
          t("connectors.notice.testFailed", { service: model.name }),
          String(e),
          language,
        ),
      );
    } finally {
      setTesting((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }
  const filtered = data.providers.filter((p) => {
    const isConnected = Boolean(
      p.configured || p.credentialType || p.credentialError,
    );
    return (
      (p.name + " " + p.id).toLowerCase().includes(query.toLowerCase()) &&
      (providerScope === "all" ||
        (providerScope === "connected" ? isConnected : !isConnected))
    );
  });
  const connected = filtered.filter(
    (p) => p.configured || p.credentialType || p.credentialError,
  );
  const others = filtered.filter((p) => !connected.includes(p));
  const modelSearch = modelQuery.trim().toLowerCase();
  const modelFiltering = !!modelSearch || modelCapability !== "all";
  const modelGroups = data.providers
    .filter((p) => p.configured || p.credentialType || p.credentialError)
    .map((p) => ({
      ...p,
      totalCount: p.models.length,
      selectedCount: p.models.filter(
        (m) => !hiddenModels.has(p.id + "/" + m.id),
      ).length,
      models: p.models
        .filter(
          (m) =>
            !hiddenModels.has(p.id + "/" + m.id) &&
            (modelCapability !== "thinking" || m.reasoning) &&
            (modelCapability !== "vision" || m.image) &&
            (p.name + " " + m.name + " " + m.id)
              .toLowerCase()
              .includes(modelSearch),
        )
        .sort(compareModels),
    }))
    .filter(
      (p) =>
        !modelFiltering ||
        p.models.length ||
        (modelCapability === "all" &&
          (p.name + " " + p.id).toLowerCase().includes(modelSearch)),
    );
  const formatNumber = (value: number, options: Intl.NumberFormatOptions) =>
    Intl.NumberFormat(languageTag(language), options).format(value);
  const formatDuration = (ms: number) =>
    ms < 1000
      ? formatNumber(Math.round(ms), {
          style: "unit",
          unit: "millisecond",
          unitDisplay: "narrow",
        })
      : formatNumber(ms / 1000, {
          style: "unit",
          unit: "second",
          unitDisplay: "narrow",
          maximumFractionDigits: 1,
        });
  const methodName = (p: ProviderInfo) =>
    p.methods.find((m) => m.type === p.credentialType)?.name ??
    (p.configured
      ? t("settings.systemCredentials")
      : t("settings.notConnected"));
  const nav = [
    { id: "general" as const, label: t("settings.general"), icon: Settings2 },
    {
      id: "personal" as const,
      label: t("settings.personal.title"),
      icon: UserRound,
    },
    { id: "connections" as const, label: t("settings.connectors"), icon: Plug },
    { id: "providers" as const, label: t("settings.providers"), icon: Globe },
    { id: "models" as const, label: t("settings.models"), icon: Box },
    { id: "skills" as const, label: t("settings.skills"), icon: ScrollText },
  ];
  function providerRows(items: ProviderInfo[], isConnected: boolean) {
    return (
      <ItemGroup className="settings-list settings-provider-list">
        {items.map((p) => (
          <Item size="sm" role="listitem" className="settings-entry" key={p.id}>
            <ItemContent className="settings-entry-copy">
              <ItemTitle className="settings-entry-title">
                <ProviderIcon provider={p.id} />
                {p.name}
                {isConnected && (
                  <Badge variant="outline">{methodName(p)}</Badge>
                )}
              </ItemTitle>
              {p.credentialError && (
                <ItemDescription className="settings-entry-description">
                  {t("settings.savedCredentialsNeedAttention")}
                </ItemDescription>
              )}
            </ItemContent>
            <ItemActions className="settings-entry-actions">
              {isConnected ? (
                <>
                  {(p.methods.some((m) => m.interactive) ||
                    p.credentialType ||
                    p.credentialError) && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openConnect(p)}
                    >
                      <Settings2 data-icon="inline-start" aria-hidden="true" />
                      {t("common.manage")}
                    </Button>
                  )}
                </>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => openConnect(p)}
                >
                  <Plus data-icon="inline-start" />
                  {t("common.connect")}
                </Button>
              )}
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    );
  }
  return (
    <div className="settings-workspace">
      <aside className="settings-navigation">
        <BackgroundEffect
          intensity={backgroundPreview ?? undefined}
          settings={data.settings}
        />
        <Button variant="ghost" className="settings-back" onClick={onBack}>
          <ArrowLeft />
          {t("settings.backToApp")}
        </Button>
        <nav aria-label={t("settings.settingsSections")}>
          {nav.map(({ id, label, icon: Icon }) => (
            <Button
              key={id}
              variant={section === id ? "secondary" : "ghost"}
              aria-current={section === id ? "page" : undefined}
              onClick={() => setSection(id)}
            >
              <Icon data-icon="inline-start" />
              {label}
            </Button>
          ))}
        </nav>
      </aside>
      <div className="settings-pane">
        <header
          className="settings-page-heading"
          data-settings-section={section}
        >
          <h1 data-slot="settings-page-title">
            {nav.find((n) => n.id === section)?.label}
          </h1>
        </header>
        <div className="settings-scroll">
          <div className="settings-page-content" data-section={section}>
            {section === "providers" && (
              <>
                <div className="settings-toolbar">
                  <SearchInput
                    aria-label={t("settings.searchProviders")}
                    placeholder={t("settings.searchProvidersPlaceholder")}
                    value={query}
                    onValueChange={setQuery}
                  />
                  <NativeSelect
                    aria-label={t("settings.filterProviders")}
                    value={providerScope}
                    onChange={(event) => setProviderScope(event.target.value)}
                  >
                    <NativeSelectOption value="all">
                      {t("settings.allProviders")}
                    </NativeSelectOption>
                    <NativeSelectOption value="connected">
                      {t("common.connected")}
                    </NativeSelectOption>
                    <NativeSelectOption value="available">
                      {t("common.available")}
                    </NativeSelectOption>
                  </NativeSelect>
                  <TooltipIconButton
                    variant="ghost"
                    className="size-[38px] p-0"
                    size="icon"
                    aria-label={t("settings.refreshProviders")}
                    tooltip={t("settings.refreshProviders")}
                    disabled={!!refreshing}
                    onClick={() => void refreshProvider()}
                  >
                    <RefreshCw
                      className={refreshing === "all" ? "spin" : undefined}
                    />
                  </TooltipIconButton>
                </div>
                {!!connected.length && (
                  <section className="settings-section">
                    <h2
                      data-slot="settings-section-title"
                      className="settings-group-bar"
                    >
                      {t("common.connected")}
                      <span className="settings-group-count" aria-hidden="true">
                        {connected.length}
                      </span>
                    </h2>
                    {providerRows(connected, true)}
                  </section>
                )}
                {!!others.length && (
                  <section className="settings-section">
                    <h2
                      data-slot="settings-section-title"
                      className="settings-group-bar"
                    >
                      {t("common.available")}
                      <span className="settings-group-count" aria-hidden="true">
                        {others.length}
                      </span>
                    </h2>
                    {providerRows(others, false)}
                  </section>
                )}
                {!filtered.length && (
                  <p className="settings-empty">
                    {t("settings.noProvidersMatchYourFilters")}
                  </p>
                )}
              </>
            )}
            {section === "personal" && (
              <PersonalizationSettings
                conversations={data.conversations}
                settings={data.settings}
                providers={data.providers}
                models={() => setSection("models")}
                saveSettings={save}
              />
            )}
            {section === "models" && (
              <>
                <div className="settings-toolbar">
                  <SearchInput
                    aria-label={t("settings.searchModels")}
                    placeholder={t(
                      "settings.searchModelsOrProvidersPlaceholder",
                    )}
                    value={modelQuery}
                    onValueChange={(value) => {
                      setModelQuery(value);
                      setExpanded({});
                      setLimits({});
                    }}
                  />
                  <NativeSelect
                    aria-label={t("settings.filterModels")}
                    value={modelCapability}
                    onChange={(event) => {
                      setModelCapability(event.target.value);
                      setExpanded({});
                      setLimits({});
                    }}
                  >
                    <NativeSelectOption value="all">
                      {t("settings.allModels")}
                    </NativeSelectOption>
                    <NativeSelectOption value="thinking">
                      {t("settings.thinkingCapability")}
                    </NativeSelectOption>
                    <NativeSelectOption value="vision">
                      {t("settings.visionCapability")}
                    </NativeSelectOption>
                  </NativeSelect>
                </div>
                {!!modelGroups.length && (
                  <Accordion
                    className="settings-model-groups"
                    multiple
                    value={modelGroups
                      .filter(
                        (p) =>
                          expanded[p.id] ?? (modelFiltering || p.configured),
                      )
                      .map((p) => p.id)}
                    onValueChange={(values) =>
                      setExpanded((prev) => ({
                        ...prev,
                        ...Object.fromEntries(
                          modelGroups.map((p) => [p.id, values.includes(p.id)]),
                        ),
                      }))
                    }
                  >
                    {modelGroups.map((p) => (
                      <AccordionItem
                        className="settings-model-group"
                        value={p.id}
                        key={p.id}
                      >
                        <div className="settings-accordion-heading">
                          <AccordionTrigger
                            headingLevel={2}
                            iconPosition="start"
                            className="settings-model-disclosure min-w-0 items-center justify-start gap-2 border-0 hover:no-underline"
                          >
                            <span className="settings-model-heading-copy">
                              <span className="flex min-w-0 items-center gap-2">
                                <ProviderIcon provider={p.id} />
                                <span
                                  className="break-words"
                                  data-slot="model-provider-name"
                                >
                                  {p.name}
                                </span>
                              </span>
                              <span className="settings-group-count">
                                {t("settings.modelsSelectedCount", {
                                  count: p.selectedCount,
                                  total: p.totalCount,
                                })}
                                {modelFiltering && (
                                  <>
                                    {" "}
                                    ·{" "}
                                    {t("settings.modelsMatchedCount", {
                                      count: p.models.length,
                                    })}
                                  </>
                                )}
                              </span>
                            </span>
                          </AccordionTrigger>
                          <Button
                            variant="outline"
                            size="sm"
                            className="settings-model-select"
                            aria-label={t("settings.manageModelsFor", {
                              provider: p.name,
                            })}
                            onClick={() =>
                              setManageModels(
                                data.providers.find(
                                  (provider) => provider.id === p.id,
                                ),
                              )
                            }
                          >
                            <Settings2
                              data-icon="inline-start"
                              aria-hidden="true"
                            />
                            {t("common.manage")}
                          </Button>
                        </div>
                        <AccordionContent className="settings-model-panel">
                          <div className="settings-list settings-model-list">
                            {p.models.slice(0, limits[p.id] ?? 50).map((m) => {
                              const key = p.id + "/" + m.id;
                              const result = testResults[key];
                              return (
                                <div
                                  className="settings-entry settings-model-row"
                                  key={key}
                                >
                                  <div className="settings-entry-copy">
                                    <div className="settings-entry-title">
                                      {m.name}
                                    </div>
                                    <Hint
                                      content={t(
                                        "settings.contextWindowAndCapabilities",
                                      )}
                                    >
                                      <span
                                        className="settings-entry-description settings-model-meta"
                                        tabIndex={0}
                                      >
                                        {formatNumber(m.contextWindow, {
                                          notation: "compact",
                                          maximumFractionDigits: 1,
                                        })}
                                        {m.reasoning
                                          ? t("settings.thinkingSuffix")
                                          : ""}
                                        {m.image
                                          ? t("settings.visionSuffix")
                                          : ""}
                                      </span>
                                    </Hint>
                                  </div>
                                  <div className="settings-entry-actions">
                                    {m.available ? (
                                      <>
                                        {result && !testing.has(key) && (
                                          <Hint
                                            content={t(
                                              result.ok
                                                ? "settings.lastTestSucceeded"
                                                : "settings.lastTestFailed",
                                            )}
                                          >
                                            <span
                                              className="settings-model-status"
                                              data-state={
                                                result.ok ? "passed" : "failed"
                                              }
                                              tabIndex={0}
                                            >
                                              {result.ok
                                                ? formatDuration(
                                                    result.duration ?? 0,
                                                  )
                                                : t("settings.testFailed")}
                                            </span>
                                          </Hint>
                                        )}
                                        <TooltipIconButton
                                          variant="ghost"
                                          size="icon-sm"
                                          className="settings-model-test"
                                          disabled={testing.has(key)}
                                          aria-label={t(
                                            "settings.testConnectionFor",
                                            { model: m.name },
                                          )}
                                          tooltip={t(
                                            "settings.testConnectionSendsAShortRequest",
                                          )}
                                          onClick={() => void testModel(p, m)}
                                        >
                                          {testing.has(key) ? (
                                            <LoaderCircle className="spin" />
                                          ) : (
                                            <Zap />
                                          )}
                                        </TooltipIconButton>
                                      </>
                                    ) : p.configured ? (
                                      <Hint
                                        content={t(
                                          "settings.unavailableModelHint",
                                        )}
                                      >
                                        <Badge variant="outline" tabIndex={0}>
                                          {t("common.unavailable")}
                                        </Badge>
                                      </Hint>
                                    ) : null}
                                  </div>
                                </div>
                              );
                            })}
                            {!p.models.length && (
                              <p className="settings-empty">
                                {t(
                                  modelQuery.trim()
                                    ? "settings.noModelsMatchSearch"
                                    : "settings.noModelsSelected",
                                )}
                              </p>
                            )}
                            {p.models.length > (limits[p.id] ?? 50) && (
                              <Button
                                variant="ghost"
                                className="settings-model-more"
                                onClick={() =>
                                  setLimits((prev) => ({
                                    ...prev,
                                    [p.id]: (prev[p.id] ?? 50) + 50,
                                  }))
                                }
                              >
                                {t("settings.showMoreModels", {
                                  count: p.models.length - (limits[p.id] ?? 50),
                                })}
                              </Button>
                            )}
                          </div>
                        </AccordionContent>
                      </AccordionItem>
                    ))}
                  </Accordion>
                )}
                {!modelGroups.length && (
                  <div className="settings-empty">
                    {!modelFiltering &&
                    !data.providers.some((p) => p.configured) ? (
                      <>
                        <p className="font-medium text-foreground">
                          {t("settings.noProvidersConnected")}
                        </p>
                        <p className="mt-2">
                          {t("settings.emptyProvidersDescription")}
                        </p>
                        <Button
                          variant="outline"
                          className="mt-4"
                          onClick={() => goToProviders()}
                        >
                          {t("settings.goToProviders")}
                        </Button>
                      </>
                    ) : (
                      <p>
                        {t(
                          modelCapability === "all"
                            ? "settings.emptyModels"
                            : "settings.noModelsMatchYourFilters",
                        )}
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
            {section === "connections" && (
              <ConnectorSettingsTabs
                tab={connectionTab}
                onTabChange={setConnectionTab}
                onMcpChange={onMcpChange}
                data={data}
                conversation={conversation}
                onConsentChange={onConsentChange}
                refresh={refresh}
                onSuccess={onSuccess}
              />
            )}
            {section === "skills" && <SkillsSettings onSuccess={onSuccess} />}
            {section === "general" && (
              <>
                <section className="settings-section">
                  <h2
                    data-slot="settings-section-title"
                    className="settings-group-bar"
                  >
                    {t("settings.preferences")}
                  </h2>
                  <ItemGroup className="settings-list">
                    <Item size="sm" role="listitem" className="settings-entry">
                      <ItemContent className="settings-entry-copy">
                        <ItemTitle className="settings-entry-title">
                          {t("settings.language")}
                        </ItemTitle>
                      </ItemContent>
                      <NativeSelect
                        aria-label={t("settings.language")}
                        value={language}
                        onChange={(e) => {
                          const next = e.target.value as "en" | "zh";
                          void i18n
                            .changeLanguage(next)
                            .catch(() =>
                              onError(i18n.t("settings.couldNotSaveLanguage")),
                            );
                        }}
                      >
                        <NativeSelectOption value="en">
                          English
                        </NativeSelectOption>
                        <NativeSelectOption value="zh">
                          简体中文
                        </NativeSelectOption>
                      </NativeSelect>
                    </Item>
                    <Item size="sm" role="listitem" className="settings-entry">
                      <ItemTitle className="settings-entry-title">
                        {t("settings.appearance")}
                      </ItemTitle>
                      <NativeSelect
                        aria-label={t("settings.appearance")}
                        value={data.settings.theme}
                        onChange={(e) =>
                          void save({
                            theme: e.target.value as Settings["theme"],
                          }).catch((e) =>
                            onError(systemText(String(e), language)),
                          )
                        }
                      >
                        <NativeSelectOption value="light">
                          {t("settings.light")}
                        </NativeSelectOption>
                        <NativeSelectOption value="dark">
                          {t("settings.dark")}
                        </NativeSelectOption>
                        <NativeSelectOption value="system">
                          {t("settings.system")}
                        </NativeSelectOption>
                      </NativeSelect>
                    </Item>
                    <BackgroundPreferences
                      onPreview={setBackgroundPreview}
                      settings={data.settings}
                      save={save}
                      onError={onError}
                    />
                  </ItemGroup>
                </section>
                <CodeModeSetting
                  enabled={data.settings.codemodeEnabled !== false}
                  save={save}
                />
                <NetworkProxySetting
                  networkStatus={networkStatus}
                  onWarningSeen={onNetworkWarningSeen}
                  proxy={data.settings.proxy}
                  save={save}
                  onSuccess={onSuccess}
                />
                <section className="settings-section">
                  <h2
                    data-slot="settings-section-title"
                    className="settings-section-heading settings-group-bar"
                  >
                    {t("settings.localData")}
                    <Hint content={t("settings.localDataDescription")}>
                      <Button
                        variant="hint"
                        size="icon-xs"
                        className="size-5"
                        aria-label={t("settings.aboutLocalData")}
                      >
                        <Info aria-hidden="true" />
                      </Button>
                    </Hint>
                  </h2>
                  <ItemGroup className="settings-list">
                    {(
                      [
                        ["root", t("settings.dataDirectory")],
                        ["runtime", t("settings.runtimeDirectory")],
                        ["sessions", t("settings.conversationHistory")],
                        ["userData", t("settings.settingsCredentials")],
                        ["skills", t("settings.skillsDirectory")],
                      ] as const
                    ).map(([which, label]) => (
                      <Item
                        size="sm"
                        role="listitem"
                        className="settings-entry"
                        key={which}
                      >
                        <ItemContent className="settings-entry-copy">
                          <ItemTitle className="settings-entry-title">
                            {label}
                          </ItemTitle>
                          <ItemDescription className="settings-entry-description">
                            <Hint
                              content={
                                <span className="break-all">
                                  {data.paths[which]}
                                </span>
                              }
                            >
                              <span
                                className="settings-path"
                                tabIndex={0}
                                aria-label={data.paths[which]}
                              >
                                <bdi dir="ltr">{data.paths[which]}</bdi>
                              </span>
                            </Hint>
                          </ItemDescription>
                        </ItemContent>
                        <Hint content={t("settings.openFolder")}>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("settings.openLabel", { label })}
                            onClick={() =>
                              void api
                                .invoke("showPath", { which })
                                .catch((e) =>
                                  onError(systemText(String(e), language)),
                                )
                            }
                          >
                            <ArrowUpRight strokeWidth={1.75} />
                          </Button>
                        </Hint>
                      </Item>
                    ))}
                  </ItemGroup>
                  {data.diagnostics.map((message, index) => (
                    <p className="model-test-result failed" key={index}>
                      {systemText(message, language)}
                    </p>
                  ))}
                </section>
              </>
            )}
          </div>
        </div>
      </div>
      {manageModels && (
        <ModelManagementDialog
          key={manageModels.id}
          provider={manageModels}
          settings={data.settings}
          onRefresh={async () => {
            await api.invoke("refreshModels", { provider: manageModels.id });
            return refresh();
          }}
          onRefreshed={(count) =>
            onSuccess(
              t(count ? "settings.modelsAdded" : "settings.modelsRefreshed", {
                count,
              }),
            )
          }
          onClose={async (seen) => {
            try {
              if (!seen.length) return;
              await api.invoke("modelSelection", {
                provider: manageModels.id,
                reviewed: [],
                selected: [],
                seen,
              });
              await refresh();
            } catch (error) {
              onError(systemText(String(error), language));
            } finally {
              setManageModels(undefined);
            }
          }}
          onSaved={async () => {
            await refresh();
            setManageModels(undefined);
            onSuccess(t("settings.modelsSaved"));
          }}
        />
      )}
      {connect && (
        <ProviderDialog
          key={connect.id}
          provider={connect}
          onDisconnect={
            connect.credentialType || connect.credentialError
              ? (disconnect) => setRemove({ ...connect, disconnect })
              : undefined
          }
          disconnecting={removing}
          onError={providerFailure}
          onClose={() => setConnect(undefined)}
          onSaved={async () => {
            const next = await refresh();
            const model = next.providers
              .find((p) => p.id === connect.id)
              ?.models.find((m) => m.available);
            if (!next.settings.defaults && model)
              await save({
                defaults: {
                  provider: connect.id,
                  model: model.id,
                  thinking: model.levels.includes("medium")
                    ? "medium"
                    : model.levels[0],
                },
              });
            onSuccess(t("settingsFeedback.saved", { service: connect.name }));
            setConnect(undefined);
          }}
        />
      )}
      <DisconnectConfirmation
        open={!!remove}
        busy={removing}
        title={t("settings.disconnectProvider", {
          provider: remove?.name ?? "",
        })}
        description={t("settings.removeCredentialDescription", {
          method: remove ? methodName(remove) : "",
        })}
        onCancel={() => setRemove(undefined)}
        onConfirm={async () => {
          if (!remove) return;
          setRemoving(true);
          try {
            await remove.disconnect();
            await refresh();
            setRemove(undefined);
            setConnect(undefined);
            onSuccess(
              t("settingsFeedback.disconnected", { service: remove.name }),
            );
          } catch (e) {
            toast.add(
              settingsFailure(
                t("connectors.notice.removeFailed", {
                  service: remove.name,
                }),
                String(e),
                language,
              ),
            );
          } finally {
            setRemoving(false);
          }
        }}
      />
    </div>
  );
}
