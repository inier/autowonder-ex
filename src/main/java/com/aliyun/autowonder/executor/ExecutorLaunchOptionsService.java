package com.aliyun.autowonder.executor;

import com.aliyun.autowonder.common.error.BizException;
import com.aliyun.autowonder.common.error.ErrorCode;
import com.aliyun.autowonder.common.i18n.SystemMessages;
import com.aliyun.autowonder.executor.dto.ExecutorLaunchOptionsVO;
import com.aliyun.autowonder.executor.dto.ProviderModelCatalogItemVO;
import com.aliyun.autowonder.executor.dto.ProviderModelCatalogVO;
import com.aliyun.autowonder.executor.dto.SelectOptionVO;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Single server-side source of truth for the values the executor page lets an operator pick.
 * Mirrors frontend/src/features/executor/qoderOptions.ts so an MCP caller sees exactly the same
 * choices, labels and defaults as the page instead of hardcoding them.
 */
@Service
public class ExecutorLaunchOptionsService {

    private static final Logger log = LoggerFactory.getLogger(ExecutorLaunchOptionsService.class);

    public static final String CLIENT_KIND_QODER_CLI = "QODER_CLI";
    public static final String CLIENT_KIND_QODER_CN_CLI = "QODER_CN_CLI";
    public static final String CLIENT_KIND_WORKBUDDY_CLI = "WORKBUDDY_CLI";
    public static final String PROVIDER_QODER = "qoder";
    public static final String PROVIDER_QODER_CN = "qodercn";
    public static final String PROVIDER_WORKBUDDY = "workbuddy";
    public static final String PROVIDER_CLAUDE = "claude";
    public static final String PROVIDER_CODEX = "codex";
    public static final String PROVIDER_CURSOR = "cursor";

    public static final String MEMORY_MODE_PLATFORM = "platform";
    public static final String MEMORY_MODE_PROVIDER_LOCAL = "provider-local";
    public static final String MEMORY_MODE_NONE = "none";
    public static final String DEFAULT_MEMORY_MODE = MEMORY_MODE_PLATFORM;

    public static final String AUTO_MODEL = "auto";
    /**
     * The literal the page pre-fills before it validates against the live catalog. Usable model ids are rotated
     * in Redis, so this is only a hint: {@link #chooseModel} demotes it once the catalog stops offering it.
     */
    public static final String DEFAULT_MODEL = "qmodel_latest";
    public static final String DEFAULT_CONTEXT_WINDOW = "260000";
    public static final String DEFAULT_REASONING_EFFORT = "medium";
    public static final String ULTIMATE_MODEL = "ultimate";
    public static final String ULTIMATE_REASONING_EFFORT = "high";

    /** Client kinds an operator may create; the page hides every other kind from the create form. */
    private static final List<SelectOptionVO> CREATABLE_CLIENT_KINDS = List.of(
            new SelectOptionVO(CLIENT_KIND_QODER_CLI, "Qoder CLI", "国际版 Qoder CLI 执行器"),
            new SelectOptionVO(CLIENT_KIND_QODER_CN_CLI, "Qoder CLI CN", "国内版 Qoder CLI 执行器"),
            new SelectOptionVO(CLIENT_KIND_WORKBUDDY_CLI, "WorkBuddy CLI", "WorkBuddy CLI 执行器"));

    /**
     * WorkBuddy CLI has no live workspace catalog: these ids are only the *suggestions* the page offers (CLI-help ids
     * plus ids verified against the WorkBuddy platform gateway). Any syntactically valid model id is accepted on
     * create/update — see {@link #isValidWorkbuddyModelId} — and this list stays overridable via
     * {@code autowonder.executor.workbuddy-models}.
     */
    public static final String DEFAULT_WORKBUDDY_MODELS =
            "auto,deepseek-v3-2-volc,glm-5.0,glm-5.0-turbo,glm-5.1,glm-5v-turbo,kimi-k2.5,minimax-m2.7,glm-4.7,"
                    + "deepseek-v4.1-flash,glm-5.3-flash,hy4.1-flash,minimax-m3.1-flash,mimo-v2.6-pro,kimi-k3.2-flash,"
                    + "deepseek-v4.1-flash-paid,glm-5.3-flash-paid,hy4.1-flash-paid";
    public static final String WORKBUDDY_DEFAULT_MODEL = AUTO_MODEL;
    public static final String WORKBUDDY_DEFAULT_REASONING_EFFORT = "medium";
    /** The reasoning levels WorkBuddy CLI accepts on {@code --effort}; it has no context-window flag. */
    public static final List<String> WORKBUDDY_REASONING_EFFORTS =
            List.of("minimal", "low", "medium", "high", "xhigh", "max", "ultracode");

    private static final Map<String, String> PROVIDER_BY_CLIENT_KIND;

    static {
        Map<String, String> providers = new LinkedHashMap<>();
        providers.put(CLIENT_KIND_QODER_CN_CLI, PROVIDER_QODER_CN);
        providers.put(CLIENT_KIND_QODER_CLI, PROVIDER_QODER);
        providers.put(CLIENT_KIND_WORKBUDDY_CLI, PROVIDER_WORKBUDDY);
        providers.put("QODER_CLOUD_AGENT", "qca");
        providers.put("CLAUDE_CODE", PROVIDER_CLAUDE);
        providers.put("CODEX_CLI", PROVIDER_CODEX);
        providers.put("CURSOR_CLI", PROVIDER_CURSOR);
        PROVIDER_BY_CLIENT_KIND = Map.copyOf(providers);
    }

    private static final List<SelectOptionVO> MEMORY_MODES = List.of(
            new SelectOptionVO(MEMORY_MODE_PLATFORM, "平台记忆（推荐）", "由 AutoWonder 注入平台记忆"),
            new SelectOptionVO(MEMORY_MODE_PROVIDER_LOCAL, "本机 Agent 记忆", "使用执行器本机的 Agent 记忆"),
            new SelectOptionVO(MEMORY_MODE_NONE, "关闭记忆", "不注入任何记忆"));

    private static final List<SelectOptionVO> CONTEXT_WINDOWS = List.of(
            SelectOptionVO.of("1000000", "1M"),
            SelectOptionVO.of("400000", "400K"),
            SelectOptionVO.of("260000", "260K"));

    private static final List<SelectOptionVO> REASONING_EFFORTS = List.of(
            SelectOptionVO.of("max", "Max"),
            SelectOptionVO.of("xhigh", "Extra High"),
            SelectOptionVO.of("high", "High"),
            SelectOptionVO.of("medium", "Medium"),
            SelectOptionVO.of("low", "Low"),
            SelectOptionVO.of("none", "None"));

    /** Used only while no live provider catalog snapshot exists, exactly like the page's fallback. */
    private static final List<SelectOptionVO> FALLBACK_MODELS = List.of(
            SelectOptionVO.of(AUTO_MODEL, "Auto (default)"),
            SelectOptionVO.of(ULTIMATE_MODEL, "Ultimate"),
            SelectOptionVO.of("performance", "Performance"),
            SelectOptionVO.of("efficient", "Efficient"),
            SelectOptionVO.of("lite", "Lite"),
            SelectOptionVO.of("qmodel_38max", "Qwen3.8-Max"),
            SelectOptionVO.of("qfmodel", "Qwen3.8-Flash"),
            SelectOptionVO.of(DEFAULT_MODEL, "Qwen3.7-Max"),
            SelectOptionVO.of("qmodel", "Qwen3.7-Plus"),
            SelectOptionVO.of("kmodel_latest", "Kimi-K3"),
            SelectOptionVO.of("kmodel", "Kimi-K2.7-Code"),
            SelectOptionVO.of("gmodel", "GLM-5.3"),
            SelectOptionVO.of("gfmodel", "GLM-5.3-Flash"),
            SelectOptionVO.of("dmodel", "DeepSeek-V4-Pro"),
            SelectOptionVO.of("dfmodel", "DeepSeek-V4-Flash"),
            SelectOptionVO.of("mmodel", "MiniMax-M3"));

    private final ProviderModelCatalogService modelCatalogService;
    private final List<String> workbuddyModelIds;

    public ExecutorLaunchOptionsService(ProviderModelCatalogService modelCatalogService) {
        this(modelCatalogService, DEFAULT_WORKBUDDY_MODELS);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ExecutorLaunchOptionsService(ProviderModelCatalogService modelCatalogService,
            @org.springframework.beans.factory.annotation.Value("${autowonder.executor.workbuddy-models:" + DEFAULT_WORKBUDDY_MODELS + "}")
            String workbuddyModels) {
        this.modelCatalogService = modelCatalogService;
        this.workbuddyModelIds = parseWorkbuddyModels(workbuddyModels);
    }

    private static List<String> parseWorkbuddyModels(String configured) {
        List<String> ids = new ArrayList<>();
        if (configured != null) {
            for (String part : configured.split(",")) {
                String id = part.trim();
                if (!id.isEmpty() && !ids.contains(id)) {
                    ids.add(id);
                }
            }
        }
        if (ids.isEmpty()) {
            for (String id : DEFAULT_WORKBUDDY_MODELS.split(",")) {
                ids.add(id.trim());
            }
        }
        if (!ids.contains(WORKBUDDY_DEFAULT_MODEL)) {
            ids.add(0, WORKBUDDY_DEFAULT_MODEL);
        }
        return List.copyOf(ids);
    }

    /** WorkBuddy CLI executors configure model + reasoning effort ({@code --model} / {@code --effort}). */
    public List<SelectOptionVO> workbuddyModels() {
        List<SelectOptionVO> options = new ArrayList<>(workbuddyModelIds.size());
        for (String id : workbuddyModelIds) {
            options.add(SelectOptionVO.of(id, WORKBUDDY_DEFAULT_MODEL.equals(id)
                    ? SystemMessages.render("executor.option.model.auto", null, "Auto (default)") : id));
        }
        return options;
    }

    /** Reasoning levels accepted by WorkBuddy CLI's {@code --effort} flag. */
    public static List<SelectOptionVO> workbuddyReasoningEfforts() {
        List<SelectOptionVO> options = new ArrayList<>(WORKBUDDY_REASONING_EFFORTS.size());
        for (String value : WORKBUDDY_REASONING_EFFORTS) {
            options.add(SelectOptionVO.of(value, SystemMessages.render("executor.option.reasoning." + value, null, value)));
        }
        return options;
    }

    public static List<SelectOptionVO> creatableClientKinds() {
        return CREATABLE_CLIENT_KINDS.stream().map(option -> new SelectOptionVO(option.getValue(),
                option.getLabel(), SystemMessages.render(clientKindDescriptionKey(option.getValue()),
                null, option.getDescription()))).toList();
    }

    private static String clientKindDescriptionKey(String clientKind) {
        return switch (clientKind) {
            case CLIENT_KIND_QODER_CLI -> "executor.option.client.qoder_cli.description";
            case CLIENT_KIND_QODER_CN_CLI -> "executor.option.client.qoder_cn_cli.description";
            case CLIENT_KIND_WORKBUDDY_CLI -> "executor.option.client.workbuddy_cli.description";
            default -> throw new IllegalArgumentException("unknown creatable client kind");
        };
    }

    public static List<String> creatableClientKindValues() {
        return values(CREATABLE_CLIENT_KINDS);
    }

    public static List<String> memoryModeValues() {
        return values(MEMORY_MODES);
    }

    public static List<String> contextWindowValues() {
        return values(CONTEXT_WINDOWS);
    }

    public static List<String> reasoningEffortValues() {
        return values(REASONING_EFFORTS);
    }

    public static List<SelectOptionVO> fallbackModels() {
        return FALLBACK_MODELS.stream().map(option -> SelectOptionVO.of(option.getValue(),
                List.of("auto", "ultimate", "performance", "efficient", "lite").contains(option.getValue())
                        ? SystemMessages.render("executor.option.model." + option.getValue(), null, option.getLabel())
                        : option.getLabel())).toList();
    }

    /** Identity migration must never use the historical UI fallback to Claude. */
    public static String knownProvider(String clientKind) {
        return clientKind==null?null:PROVIDER_BY_CLIENT_KIND.get(clientKind.trim());
    }

    public static String resolveProvider(String clientKind) {
        String canonical = clientKind == null ? null : clientKind.trim().toUpperCase(Locale.ROOT);
        String provider = canonical == null ? null : PROVIDER_BY_CLIENT_KIND.get(canonical);
        return provider == null ? PROVIDER_CLAUDE : provider;
    }

    public static boolean isQoderFamily(String provider) {
        return PROVIDER_QODER.equals(provider) || PROVIDER_QODER_CN.equals(provider);
    }

    public static boolean isWorkbuddy(String provider) {
        return PROVIDER_WORKBUDDY.equals(provider);
    }

    /** Providers whose executors persist model / reasoning-effort launch settings. */
    public static boolean supportsModelOptions(String provider) {
        return isQoderFamily(provider) || isWorkbuddy(provider);
    }

    /** Returns the canonical client kind, or null when the page would not offer it. */
    public static String canonicalClientKind(String clientKind) {
        if (clientKind == null) {
            return null;
        }
        String upper = clientKind.trim().toUpperCase(Locale.ROOT);
        return PROVIDER_BY_CLIENT_KIND.containsKey(upper) ? upper : null;
    }

    public static boolean isCreatableClientKind(String clientKind) {
        String canonical = canonicalClientKind(clientKind);
        return CLIENT_KIND_QODER_CLI.equals(canonical) || CLIENT_KIND_QODER_CN_CLI.equals(canonical)
                || CLIENT_KIND_WORKBUDDY_CLI.equals(canonical);
    }

    /**
     * Every value the launch-command form offers for one client kind, with the page's defaults. The live catalog is
     * read for {@code tenantId} only, so a workspace never sees another workspace's quota-limited model list.
     */
    public ExecutorLaunchOptionsVO launchOptions(long tenantId, String clientKind) {
        String canonical = requireCreatableClientKind(clientKind);
        String provider = resolveProvider(canonical);
        boolean qoderFamily = isQoderFamily(provider);
        boolean workbuddy = isWorkbuddy(provider);
        // The live catalog is Qoder-family only; WorkBuddy CLI exposes a fixed list from its own CLI help and has no
        // context-window flag, so it offers model + reasoning effort only.
        ProviderModelCatalogVO catalog = qoderFamily ? liveCatalog(tenantId, provider) : null;
        List<SelectOptionVO> models = workbuddy ? workbuddyModels()
                : !qoderFamily ? List.of()
                : catalog == null ? fallbackModels() : toOptions(catalog.getModels());
        ExecutorLaunchOptionsVO vo = new ExecutorLaunchOptionsVO();
        vo.setClientKind(canonical);
        vo.setProvider(provider);
        vo.setModels(models);
        vo.setReasoningEfforts(qoderFamily ? REASONING_EFFORTS.stream().map(option -> SelectOptionVO.of(option.getValue(),
                SystemMessages.render("executor.option.reasoning." + option.getValue(), null, option.getLabel()))).toList()
                : workbuddy ? workbuddyReasoningEfforts() : List.of());
        vo.setContextWindows(qoderFamily ? CONTEXT_WINDOWS.stream().map(option -> SelectOptionVO.of(option.getValue(), option.getLabel())).toList()
                : List.of());
        vo.setMemoryModes(MEMORY_MODES.stream().map(option -> new SelectOptionVO(option.getValue(),
                SystemMessages.render("executor.option.memory." + option.getValue().replace('-', '_') + ".label", null, option.getLabel()),
                SystemMessages.render("executor.option.memory." + option.getValue().replace('-', '_') + ".description", null, option.getDescription()))).toList());
        vo.setDefaultModel(qoderFamily ? chooseModel(models, DEFAULT_MODEL)
                : workbuddy ? chooseModel(models, WORKBUDDY_DEFAULT_MODEL) : null);
        vo.setDefaultCreateModel(qoderFamily ? chooseModel(models, AUTO_MODEL)
                : workbuddy ? chooseModel(models, AUTO_MODEL) : null);
        vo.setDefaultReasoningEffort(qoderFamily ? defaultReasoningEffort(vo.getDefaultModel())
                : workbuddy ? WORKBUDDY_DEFAULT_REASONING_EFFORT : null);
        vo.setDefaultContextWindow(qoderFamily ? DEFAULT_CONTEXT_WINDOW : null);
        vo.setDefaultMemoryMode(DEFAULT_MEMORY_MODE);
        vo.setModelCatalogLastSuccessfulAt(catalog == null ? null : catalog.getLastSuccessfulAt());
        return vo;
    }

    /**
     * The catalog Redis refreshes automatically for one workspace and provider, or null while that workspace has no
     * usable snapshot, so a caller can report "no live ids yet" instead of passing the built-in fallback list off as
     * the current one.
     */
    public ProviderModelCatalogVO liveCatalog(long tenantId, String provider) {
        if (!isQoderFamily(provider)) {
            return null;
        }
        ProviderModelCatalogVO catalog = readCatalogQuietly(tenantId, provider);
        return catalog == null || toOptions(catalog.getModels()).isEmpty() ? null : catalog;
    }

    /**
     * The ids the workspace's catalog currently holds for one provider, in catalog order. Empty while no usable
     * snapshot exists, so a caller can tell "no live ids yet" apart from the built-in fallback list.
     */
    public List<String> liveModelIds(long tenantId, String provider) {
        ProviderModelCatalogVO catalog = liveCatalog(tenantId, provider);
        return catalog == null ? List.of() : values(toOptions(catalog.getModels()));
    }

    /** The workspace's live provider catalog when one exists, otherwise the fallback list the page also uses. */
    public List<SelectOptionVO> models(long tenantId, String provider) {
        if (isWorkbuddy(provider)) {
            return workbuddyModels();
        }
        if (!isQoderFamily(provider)) {
            return List.of();
        }
        ProviderModelCatalogVO catalog = readCatalogQuietly(tenantId, provider);
        List<SelectOptionVO> models = catalog == null ? List.of() : toOptions(catalog.getModels());
        return models.isEmpty() ? fallbackModels() : models;
    }

    public String requireCreatableClientKind(String clientKind) {
        return requireCreatableClientKind(clientKind, ErrorCode.MCP_TOOL_ARGUMENT_INVALID);
    }

    /**
     * The one client-kind gate every create entry shares (MCP and REST), so neither can persist a null
     * or non-creatable kind. Each entry passes the error code its own callers understand.
     */
    public static String requireCreatableClientKind(String clientKind, ErrorCode invalid) {
        if (!isCreatableClientKind(clientKind)) {
            throw BizException.keyed(invalid, "executor.option.only_supported",
                    new Object[]{"clientKind", String.join("/", creatableClientKindValues())},
                    "clientKind 仅支持 " + String.join("/", creatableClientKindValues()));
        }
        return canonicalClientKind(clientKind);
    }

    public String resolveMemoryMode(String requested) {
        if (isBlank(requested)) {
            return DEFAULT_MEMORY_MODE;
        }
        String value = requested.trim();
        if (memoryModeValues().contains(value)) {
            return value;
        }
        throw invalid("memoryMode", memoryModeValues());
    }

    public String resolveContextWindow(String requested) {
        if (isBlank(requested)) {
            return DEFAULT_CONTEXT_WINDOW;
        }
        String value = requested.trim();
        if (contextWindowValues().contains(value)) {
            return value;
        }
        throw invalid("contextWindow", contextWindowValues());
    }

    public String resolveReasoningEffort(String model, String requested) {
        if (isBlank(requested)) {
            return defaultReasoningEffort(model);
        }
        String value = requested.trim();
        if (reasoningEffortValues().contains(value)) {
            return value;
        }
        throw invalid("reasoningEffort", reasoningEffortValues());
    }

    /**
     * WorkBuddy CLI forwards any model id to the platform gateway, so acceptance is syntactic only — the
     * configured list above is a suggestion, not an allowlist. Verified live against the WorkBuddy gateway:
     * unknown ids fail at first model turn with {@code 400 model not allowed}, never at config save.
     */
    public static boolean isValidWorkbuddyModelId(String model) {
        return model != null && model.matches("[A-Za-z0-9_.:/+-]{1,200}");
    }

    /** WorkBuddy CLI accepts {@code --effort minimal|low|medium|high|xhigh|max|ultracode}. */
    public String resolveWorkbuddyReasoningEffort(String requested) {
        if (isBlank(requested)) {
            return WORKBUDDY_DEFAULT_REASONING_EFFORT;
        }
        String value = requested.trim();
        if (WORKBUDDY_REASONING_EFFORTS.contains(value)) {
            return value;
        }
        throw invalid("reasoningEffort", WORKBUDDY_REASONING_EFFORTS);
    }

    public static String defaultReasoningEffort(String model) {
        return ULTIMATE_MODEL.equals(model) ? ULTIMATE_REASONING_EFFORT : DEFAULT_REASONING_EFFORT;
    }

    /** Mirrors the page's chooseQoderModel(): keep the preferred model while it is still offered. */
    public static String chooseModel(List<SelectOptionVO> models, String preferred) {
        List<String> modelValues = values(models);
        if (preferred != null && modelValues.contains(preferred)) {
            return preferred;
        }
        if (modelValues.contains(AUTO_MODEL)) {
            return AUTO_MODEL;
        }
        return modelValues.isEmpty() ? preferred : modelValues.get(0);
    }

    private ProviderModelCatalogVO readCatalogQuietly(long tenantId, String provider) {
        if (modelCatalogService == null) {
            return null;
        }
        try {
            return modelCatalogService.read(tenantId, provider);
        } catch (RuntimeException exception) {
            log.warn("provider model catalog unavailable tenantId={} provider={}, falling back to static models",
                    tenantId, provider, exception);
            return null;
        }
    }

    private static List<SelectOptionVO> toOptions(List<ProviderModelCatalogItemVO> items) {
        List<SelectOptionVO> options = new ArrayList<>();
        if (items == null) {
            return options;
        }
        for (ProviderModelCatalogItemVO item : items) {
            if (item == null || isBlank(item.getId())) {
                continue;
            }
            String label = isBlank(item.getName()) ? item.getId() : item.getName();
            options.add(SelectOptionVO.of(item.getId(), label));
        }
        return options;
    }

    private static List<String> values(List<SelectOptionVO> options) {
        List<String> values = new ArrayList<>(options.size());
        for (SelectOptionVO option : options) {
            values.add(option.getValue());
        }
        return List.copyOf(values);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    private static BizException invalid(String field, List<String> allowed) {
        return BizException.keyed(ErrorCode.MCP_TOOL_ARGUMENT_INVALID, "executor.option.only_supported",
                new Object[]{field, String.join("/", allowed)}, field + " 仅支持 " + String.join("/", allowed));
    }
}
