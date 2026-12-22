import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { Hint } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/i18n";
import "./background-models.css";
import { ModelMenu } from "./ModelMenu";
import { settingsFailure } from "./settings-notification";
import { backgroundModel } from "../../../../shared/contracts";
import type {
  ProviderInfo,
  ReportSummaryModel,
  Settings,
} from "../../../../shared/contracts";

/** Turning summaries on starts from the chat's default model, when usable. */
export function initialSummaryModels(
  settings: Settings,
  providers: ProviderInfo[],
): ReportSummaryModel[] {
  const chosen = settings.defaults;
  const available = providers
    .find((item) => item.id === chosen?.provider)
    ?.models.some((item) => item.id === chosen?.model && item.available);
  return chosen && available
    ? [{ provider: chosen.provider, model: chosen.model }]
    : [];
}

/** Saves a settings change and reports a failure. */
function useSave(save: (patch: Partial<Settings>) => Promise<void>) {
  const { t, language } = useAppTranslation();
  const [pending, setPending] = useState(false);
  return {
    pending,
    change: async (patch: Partial<Settings>) => {
      setPending(true);
      try {
        await save(patch);
      } catch (error) {
        toast.add(
          settingsFailure(
            t("settings.report.saveFailed"),
            String(error),
            language,
            false,
            t("settingsFeedback.unknown"),
          ),
        );
      } finally {
        setPending(false);
      }
    },
  };
}

interface ModelSettings {
  settings: Settings;
  providers: ProviderInfo[];
  save: (patch: Partial<Settings>) => Promise<void>;
  onManageModels: () => void;
}

/** Chooses, or clears, the one model that Insights and Memory use. */
export function BackgroundModel({
  settings,
  providers,
  save,
  onManageModels,
}: ModelSettings) {
  const { t } = useAppTranslation();
  const { pending, change } = useSave(save);
  const model = backgroundModel(settings);
  const root = useRef<HTMLDivElement>(null);
  const cleared = useRef(false);
  // The clear button goes away with the model; keep the focus in the row.
  useEffect(() => {
    if (pending || !cleared.current) return;
    cleared.current = false;
    root.current?.querySelector("button")?.focus();
  }, [pending]);
  return (
    <div ref={root} className="background-model">
      <ModelMenu
        data={{ settings, providers }}
        value={model && { ...model, thinking: model.thinking ?? "off" }}
        disabled={pending}
        addLabel={t("models.chooseModel")}
        anchor={root}
        onChange={(next) => void change({ backgroundModels: [next] })}
        onManage={onManageModels}
      />
      {model && (
        <Hint content={t("models.clear")}>
          <Button
            variant="ghost"
            size="icon-xs"
            className="background-model-clear"
            disabled={pending}
            aria-label={t("models.clear")}
            onClick={() => {
              cleared.current = true;
              void change({ backgroundModels: [] });
            }}
          >
            <X />
          </Button>
        </Hint>
      )}
    </div>
  );
}

/** Whether to summarize with AI, and the model to use. */
export function ReportSettings(props: ModelSettings) {
  const { settings, providers, save } = props;
  const { t } = useAppTranslation();
  const { pending, change } = useSave(save);
  const enabled = settings.reportSummary?.enabled ?? false;
  const turn = (enabled: boolean) => {
    const model = backgroundModel(settings);
    const models = model
      ? [model]
      : enabled
        ? initialSummaryModels(settings, providers)
        : [];
    void change({
      reportSummary: { enabled, models },
      backgroundModels: models,
    });
  };
  return (
    <div className="report-settings">
      <div className="report-settings-row">
        <span className="report-settings-copy">
          <FieldLabel htmlFor="report-summary-enabled" className="font-normal">
            {t("settings.report.enable")}
          </FieldLabel>
          <span id="report-summary-hint">
            {t("settings.report.enableHint")}
          </span>
        </span>
        <Switch
          id="report-summary-enabled"
          aria-describedby="report-summary-hint"
          aria-busy={pending}
          checked={enabled}
          disabled={pending}
          onCheckedChange={turn}
        />
      </div>
      {enabled && (
        <div className="report-settings-row report-settings-model">
          <span className="report-settings-copy">
            <div>{t("settings.report.model")}</div>
            <span>{t("settings.report.modelHint")}</span>
          </span>
          <BackgroundModel {...props} />
        </div>
      )}
    </div>
  );
}
