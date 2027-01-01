import { i18n } from '@/shared/i18n';
import type { ExecutorModelCatalogModel, ExecutorModelCatalogProvider } from './api';

export type QoderSelectOption = { value: string; label: string };

export type QoderModelOptions = {
  contextWindows: QoderSelectOption[];
  reasoningEfforts: QoderSelectOption[];
  defaultContextWindow: string;
  defaultReasoningEffort: string;
};

const QODER_MODELS: { value: string; label?: string; key?: 'modelAuto' | 'modelUltimate' | 'modelPerformance' | 'modelEfficient' | 'modelLite' }[] = [
  { value: 'auto', key: 'modelAuto' },
  { value: 'ultimate', key: 'modelUltimate' },
  { value: 'performance', key: 'modelPerformance' },
  { value: 'efficient', key: 'modelEfficient' },
  { value: 'lite', key: 'modelLite' },
  { value: 'qmodel_38max', label: 'Qwen3.8-Max' },
  { value: 'qfmodel', label: 'Qwen3.8-Flash' },
  { value: 'qmodel_latest', label: 'Qwen3.7-Max' },
  { value: 'qmodel', label: 'Qwen3.7-Plus' },
  { value: 'kmodel_latest', label: 'Kimi-K3' },
  { value: 'kmodel', label: 'Kimi-K2.7-Code' },
  { value: 'gmodel', label: 'GLM-5.3' },
  { value: 'gfmodel', label: 'GLM-5.3-Flash' },
  { value: 'dmodel', label: 'DeepSeek-V4-Pro' },
  { value: 'dfmodel', label: 'DeepSeek-V4-Flash' },
  { value: 'mmodel', label: 'MiniMax-M3' },
];

export function qoderProviderForClientKind(kind?: string | null): ExecutorModelCatalogProvider | undefined {
  if (kind === 'QODER_CLI') return 'qoder';
  if (kind === 'QODER_CN_CLI') return 'qodercn';
  return undefined;
}

export function resolveQoderModelOptions(models?: ExecutorModelCatalogModel[] | null): QoderSelectOption[] {
  return models?.length
    ? models.map(({ id, name }) => ({ value: id, label: name }))
    : QODER_MODELS.map(({ value, label, key }) => ({ value, label: key ? i18n.t(`executor:${key}`) : label! }));
}

export function chooseQoderModel(options: QoderSelectOption[], saved?: string): string {
  if (saved && options.some((option) => option.value === saved)) return saved;
  return options.find((option) => option.value === 'auto')?.value ?? options[0]?.value ?? '';
}

const CONTEXT_WINDOWS: QoderSelectOption[] = [
  { value: '1000000', label: '1M' },
  { value: '400000', label: '400K' },
  { value: '260000', label: '260K' },
];

export function qoderOptionsForModel(model: string): QoderModelOptions {
  return {
    contextWindows: CONTEXT_WINDOWS,
    reasoningEfforts: [
      { value: 'max', label: i18n.t('executor:reasonMax') },
      { value: 'xhigh', label: i18n.t('executor:reasonExtraHigh') },
      { value: 'high', label: i18n.t('executor:reasonHigh') },
      { value: 'medium', label: i18n.t('executor:reasonMedium') },
      { value: 'low', label: i18n.t('executor:reasonLow') },
      { value: 'none', label: i18n.t('executor:reasonNone') },
    ],
    defaultContextWindow: '260000',
    defaultReasoningEffort: model === 'ultimate' ? 'high' : 'medium',
  };
}

export type QoderLaunchOptions = {
  model: string;
  contextWindow: string;
  reasoningEffort: string;
};

export function resolveQoderLaunchOptions(model: string, current: Partial<QoderLaunchOptions>): QoderLaunchOptions {
  const options = qoderOptionsForModel(model);
  return {
    model,
    reasoningEffort: options.reasoningEfforts.some(({ value }) => value === current.reasoningEffort)
      ? current.reasoningEffort! : options.defaultReasoningEffort,
    contextWindow: options.contextWindows.some(({ value }) => value === current.contextWindow)
      ? current.contextWindow! : options.defaultContextWindow,
  };
}

// --- WorkBuddy CLI -------------------------------------------------------------------------------------------
// WorkBuddy CLI has no live catalog: these ids are only suggestions (CLI-help ids plus ids verified against the
// WorkBuddy gateway — mirror of the backend DEFAULT_WORKBUDDY_MODELS). Any syntactically valid model id is accepted,
// the page therefore offers a free-text combo. Levels are those accepted by `--effort`; there is no context-window flag.

export const WORKBUDDY_DEFAULT_REASONING_EFFORT = 'medium';
const WORKBUDDY_REASONING_EFFORT_VALUES = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'];

const WORKBUDDY_SUGGESTED_MODELS = [
  'deepseek-v3-2-volc', 'glm-5.0', 'glm-5.0-turbo', 'glm-5.1', 'glm-5v-turbo', 'kimi-k2.5', 'minimax-m2.7', 'glm-4.7',
  'deepseek-v4.1-flash', 'glm-5.3-flash', 'hy4.1-flash', 'minimax-m3.1-flash', 'mimo-v2.6-pro', 'kimi-k3.2-flash',
  'deepseek-v4.1-flash-paid', 'glm-5.3-flash-paid', 'hy4.1-flash-paid',
];

export function workbuddyModelOptions(): QoderSelectOption[] {
  return [
    { value: 'auto', label: i18n.t('executor:modelAuto') },
    ...WORKBUDDY_SUGGESTED_MODELS.map((id) => ({ value: id, label: id })),
  ];
}

export function workbuddyReasoningOptions(): QoderSelectOption[] {
  return [
    { value: 'minimal', label: i18n.t('executor:reasonMinimal') },
    { value: 'low', label: i18n.t('executor:reasonLow') },
    { value: 'medium', label: i18n.t('executor:reasonMedium') },
    { value: 'high', label: i18n.t('executor:reasonHigh') },
    { value: 'xhigh', label: i18n.t('executor:reasonExtraHigh') },
    { value: 'max', label: i18n.t('executor:reasonMax') },
    { value: 'ultracode', label: i18n.t('executor:reasonUltracode') },
  ];
}

export function isWorkbuddyKind(kind?: string | null): boolean {
  return kind === 'WORKBUDDY_CLI';
}

/** Client kinds whose launch config persists a model / reasoning effort (and, for Qoder, a context window). */
export function isModelConfigurableKind(kind?: string | null): boolean {
  return kind === 'QODER_CLI' || kind === 'QODER_CN_CLI' || kind === 'WORKBUDDY_CLI';
}

/** Only the Qoder family exposes a context-window flag; WorkBuddy CLI has none. */
export function supportsContextWindowKind(kind?: string | null): boolean {
  return kind === 'QODER_CLI' || kind === 'QODER_CN_CLI';
}

export function modelOptionsForKind(kind: string | null | undefined, catalog?: ExecutorModelCatalogModel[] | null): QoderSelectOption[] {
  if (isWorkbuddyKind(kind)) return workbuddyModelOptions();
  if (supportsContextWindowKind(kind)) return resolveQoderModelOptions(catalog);
  return [];
}

export function reasoningOptionsForKind(kind: string | null | undefined): QoderSelectOption[] {
  if (isWorkbuddyKind(kind)) return workbuddyReasoningOptions();
  if (supportsContextWindowKind(kind)) return qoderOptionsForModel('auto').reasoningEfforts;
  return [];
}

export function contextWindowOptionsForKind(kind: string | null | undefined): QoderSelectOption[] {
  return supportsContextWindowKind(kind) ? qoderOptionsForModel('auto').contextWindows : [];
}

export type ModelSelectionPatch = { model: string; reasoningEffort: string; contextWindow?: string };

/** Patch applied when the selected model (or client kind) changes in the create / startup dialogs. */
export function applyModelSelection(
  kind: string | null | undefined,
  model: string,
  current: { reasoningEffort?: string; contextWindow?: string },
): ModelSelectionPatch {
  if (isWorkbuddyKind(kind)) {
    return {
      model,
      reasoningEffort: current.reasoningEffort && WORKBUDDY_REASONING_EFFORT_VALUES.includes(current.reasoningEffort)
        ? current.reasoningEffort : WORKBUDDY_DEFAULT_REASONING_EFFORT,
    };
  }
  return resolveQoderLaunchOptions(model, current);
}

