import { i18n } from '@/shared/i18n';
import { describe, expect, it } from 'vitest';
import {
  applyModelSelection,
  chooseQoderModel,
  contextWindowOptionsForKind,
  isModelConfigurableKind,
  modelOptionsForKind,
  qoderOptionsForModel,
  qoderProviderForClientKind,
  reasoningOptionsForKind,
  resolveQoderModelOptions,
  supportsContextWindowKind,
  workbuddyModelOptions,
  workbuddyReasoningOptions,
} from './qoderOptions';

describe('qoder model catalog helpers', () => {
  it.each([
    ['QODER_CLI', 'qoder'],
    ['QODER_CN_CLI', 'qodercn'],
    ['CLAUDE_CODE', undefined],
    [undefined, undefined],
    // 历史数据的 clientKind 为 null 时同样不算 Qoder 系，不得解析出 provider
    [null, undefined],
  ])('maps %s to its catalog provider', (clientKind, provider) => {
    expect(qoderProviderForClientKind(clientKind)).toBe(provider);
  });

  it('uses dynamic catalog IDs and names instead of static models', () => {
    expect(resolveQoderModelOptions([
      { id: 'qoder-model-id', name: 'Qoder dynamic model' },
      { id: 'second-model-id', name: 'Second dynamic model' },
    ])).toEqual([
      { value: 'qoder-model-id', label: 'Qoder dynamic model' },
      { value: 'second-model-id', label: 'Second dynamic model' },
    ]);
  });

  it('returns every static fallback option for an empty catalog', () => {
    for (const catalog of [[], undefined]) {
      expect(resolveQoderModelOptions(catalog).map(({ value }) => value)).toEqual([
        'auto', 'ultimate', 'performance', 'efficient', 'lite',
        'qmodel_38max', 'qfmodel', 'qmodel_latest', 'qmodel',
        'kmodel_latest', 'kmodel', 'gmodel', 'gfmodel',
        'dmodel', 'dfmodel', 'mmodel',
      ]);
    }
  });

  it('keeps a saved model when it remains in the resolved options', () => {
    const options = resolveQoderModelOptions([{ id: 'qoder-model-id', name: 'Qoder dynamic model' }]);

    expect(chooseQoderModel(options, 'qoder-model-id')).toBe('qoder-model-id');
  });

  it('chooses auto when available and otherwise the first model for stale preferences', () => {
    expect(chooseQoderModel(resolveQoderModelOptions([]), 'removed-model')).toBe('auto');
    expect(chooseQoderModel([
      { value: 'qoder-model-id', label: 'Qoder dynamic model' },
      { value: 'second-model-id', label: 'Second dynamic model' },
    ], 'removed-model')).toBe('qoder-model-id');
    expect(chooseQoderModel([], 'removed-model')).toBe('');
  });
});

it('resolves current-locale fallback options without changing defaults or catalog names', async () => {
  await i18n.changeLanguage('zh-CN');
  expect(resolveQoderModelOptions([])[0]).toEqual({ value: 'auto', label: '自动（默认）' });
  expect(qoderOptionsForModel('ultimate').reasoningEfforts[2]).toEqual({ value: 'high', label: '高' });
  await i18n.changeLanguage('en-US');
  expect(resolveQoderModelOptions([])[0]).toEqual({ value: 'auto', label: 'Auto (default)' });
  expect(qoderOptionsForModel('ultimate').defaultReasoningEffort).toBe('high');
  expect(qoderOptionsForModel('__proto__').defaultReasoningEffort).toBe('medium');
  expect(resolveQoderModelOptions([{ id: 'auto', name: '用户模型名称' }])[0].label).toBe('用户模型名称');
  await i18n.changeLanguage('zh-CN');
});

describe('WorkBuddy CLI launch options', () => {
  it('offers the WorkBuddy model list and effort levels but no context window', async () => {
    await i18n.changeLanguage('zh-CN');
    expect(workbuddyModelOptions().map(({ value }) => value)).toEqual([
      'auto', 'deepseek-v3-2-volc', 'glm-5.0', 'glm-5.0-turbo', 'glm-5.1', 'glm-5v-turbo', 'kimi-k2.5',
      'minimax-m2.7', 'glm-4.7', 'deepseek-v4.1-flash', 'glm-5.3-flash', 'hy4.1-flash', 'minimax-m3.1-flash',
      'mimo-v2.6-pro', 'kimi-k3.2-flash', 'deepseek-v4.1-flash-paid', 'glm-5.3-flash-paid', 'hy4.1-flash-paid',
    ]);
    expect(workbuddyModelOptions()[0]).toEqual({ value: 'auto', label: '自动（默认）' });
    expect(workbuddyModelOptions().find(({ value }) => value === 'glm-5.1')).toEqual({ value: 'glm-5.1', label: 'glm-5.1' });
    expect(workbuddyReasoningOptions()).toEqual([
      { value: 'minimal', label: '极低' },
      { value: 'low', label: '低' },
      { value: 'medium', label: '中' },
      { value: 'high', label: '高' },
      { value: 'xhigh', label: '极高' },
      { value: 'max', label: '最高' },
      { value: 'ultracode', label: 'UltraCode（实验）' },
    ]);
    expect(modelOptionsForKind('WORKBUDDY_CLI')).toEqual(workbuddyModelOptions());
    expect(reasoningOptionsForKind('WORKBUDDY_CLI')).toEqual(workbuddyReasoningOptions());
    expect(contextWindowOptionsForKind('WORKBUDDY_CLI')).toEqual([]);
    await i18n.changeLanguage('zh-CN');
  });

  it('distinguishes model-configurable kinds from context-window-capable kinds', () => {
    expect(isModelConfigurableKind('WORKBUDDY_CLI')).toBe(true);
    expect(isModelConfigurableKind('QODER_CLI')).toBe(true);
    expect(isModelConfigurableKind('QODER_CN_CLI')).toBe(true);
    expect(isModelConfigurableKind('CLAUDE_CODE')).toBe(false);
    expect(isModelConfigurableKind(null)).toBe(false);
    expect(supportsContextWindowKind('WORKBUDDY_CLI')).toBe(false);
    expect(supportsContextWindowKind('QODER_CLI')).toBe(true);
  });

  it('applies WorkBuddy model changes without inventing a context window', () => {
    expect(applyModelSelection('WORKBUDDY_CLI', 'kimi-k2.5', { reasoningEffort: 'high' }))
      .toEqual({ model: 'kimi-k2.5', reasoningEffort: 'high' });
    // 自由输入的模型 ID 原样保留（后端只做语法校验），ultracode 是合法强度
    expect(applyModelSelection('WORKBUDDY_CLI', 'team-private-model_x9', { reasoningEffort: 'ultracode' }))
      .toEqual({ model: 'team-private-model_x9', reasoningEffort: 'ultracode' });
    // Qoder 的 none 不在 WorkBuddy 的取值里，回落到默认 medium
    expect(applyModelSelection('WORKBUDDY_CLI', 'glm-5.1', { reasoningEffort: 'none', contextWindow: '400000' }))
      .toEqual({ model: 'glm-5.1', reasoningEffort: 'medium' });
    expect(applyModelSelection('WORKBUDDY_CLI', 'auto', {})).toEqual({ model: 'auto', reasoningEffort: 'medium' });
    // Qoder 仍按模型解析默认值并保留上下文窗口
    expect(applyModelSelection('QODER_CLI', 'ultimate', { reasoningEffort: 'low', contextWindow: '400000' }))
      .toEqual({ model: 'ultimate', reasoningEffort: 'low', contextWindow: '400000' });
  });
});
