import { useState } from "react";
import { Info, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/tooltip";
import { useAppTranslation } from "@/i18n";
import type {
  ProviderInfo,
  ReportSummaryModel,
  Selection,
  Settings,
} from "../../../../shared/contracts";
import { ModelMenu } from "./ModelMenu";
import { initialSummaryModels } from "./ReportSettings";

/** Asks for a background model when none is set, or to try another one. */
export function MemoryModelCard({
  settings,
  providers,
  current,
  onStart,
  onClose,
  onManage,
}: {
  settings: Settings;
  providers: ProviderInfo[];
  /** The background model already chosen, if any. */
  current?: ReportSummaryModel;
  onStart: (model: ReportSummaryModel) => void;
  onClose: () => void;
  onManage: () => void;
}) {
  const { t } = useAppTranslation();
  const [model, setModel] = useState<Selection | undefined>(() => {
    const first = current ?? initialSummaryModels(settings, providers)[0];
    return first && { ...first, thinking: first.thinking ?? "off" };
  });
  return (
    <div
      role="group"
      aria-labelledby="memory-model-title"
      className="personal-setup"
    >
      <div className="personal-setup-head">
        <strong id="memory-model-title">
          {t("settings.personal.setupTitle")}
        </strong>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t("common.cancel")}
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <ModelMenu
        data={{ settings, providers }}
        value={model}
        addLabel={t("models.chooseModel")}
        onChange={setModel}
        onManage={onManage}
      />
      <p>
        {t("settings.personal.privacy")}{" "}
        <Hint content={t("settings.personal.privacyDetail")}>
          <button
            type="button"
            className="personal-setup-info"
            aria-label={t("settings.personal.privacyDetail")}
          >
            <Info />
          </button>
        </Hint>
      </p>
      <Button
        autoFocus={!!model}
        disabled={!model}
        onClick={() => model && onStart(model)}
      >
        {t("settings.personal.start")}
      </Button>
    </div>
  );
}
