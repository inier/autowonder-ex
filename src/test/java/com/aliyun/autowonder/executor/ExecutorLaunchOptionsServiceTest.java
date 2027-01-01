package com.aliyun.autowonder.executor;

import com.aliyun.autowonder.common.error.BizException;
import com.aliyun.autowonder.executor.dto.ExecutorLaunchOptionsVO;
import com.aliyun.autowonder.executor.dto.ProviderModelCatalogItemVO;
import com.aliyun.autowonder.executor.dto.ProviderModelCatalogVO;
import com.aliyun.autowonder.executor.dto.SelectOptionVO;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.Date;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

/**
 * The MCP tools must offer exactly the choices frontend/src/features/executor/qoderOptions.ts offers,
 * so these tests pin both the option lists and the page's default-selection behaviour.
 */
class ExecutorLaunchOptionsServiceTest {

    private static final long WORKSPACE = 100L;

    ProviderModelCatalogService modelCatalogService;
    ExecutorLaunchOptionsService service;

    @BeforeEach
    void setUp() {
        modelCatalogService = mock(ProviderModelCatalogService.class);
        service = new ExecutorLaunchOptionsService(modelCatalogService);
    }

    @Test
    void launchOptionsFallsBackToTheStaticModelListWithoutACatalog() {
        when(modelCatalogService.read(WORKSPACE, "qoder")).thenReturn(new ProviderModelCatalogVO("qoder", List.of(), null));

        ExecutorLaunchOptionsVO vo = service.launchOptions(WORKSPACE, "QODER_CLI");

        assertEquals("QODER_CLI", vo.getClientKind());
        assertEquals("qoder", vo.getProvider());
        assertEquals(ExecutorLaunchOptionsService.fallbackModels(), vo.getModels());
        assertEquals("qmodel_latest", vo.getDefaultModel());
        assertEquals("auto", vo.getDefaultCreateModel());
        assertEquals("medium", vo.getDefaultReasoningEffort());
        assertEquals("260000", vo.getDefaultContextWindow());
        assertEquals("platform", vo.getDefaultMemoryMode());
        assertNull(vo.getModelCatalogLastSuccessfulAt());
    }

    @Test
    void launchOptionsPrefersTheLiveCatalogAndReportsItsRefreshTime() {
        Date refreshedAt = new Date(1_800_000_000_000L);
        when(modelCatalogService.read(WORKSPACE, "qodercn")).thenReturn(new ProviderModelCatalogVO("qodercn",
                java.util.Arrays.asList(new ProviderModelCatalogItemVO("qmodel_latest", "Qwen3.7-Max"),
                        new ProviderModelCatalogItemVO("lite", null),
                        new ProviderModelCatalogItemVO("  ", "ignored"),
                        null),
                refreshedAt));

        ExecutorLaunchOptionsVO vo = service.launchOptions(WORKSPACE, "qoder_cn_cli");

        assertEquals("QODER_CN_CLI", vo.getClientKind());
        assertEquals("qodercn", vo.getProvider());
        assertEquals(List.of(new SelectOptionVO("qmodel_latest", "Qwen3.7-Max", null),
                new SelectOptionVO("lite", "lite", null)), vo.getModels());
        assertEquals("qmodel_latest", vo.getDefaultModel());
        assertEquals("qmodel_latest", vo.getDefaultCreateModel());
        assertEquals(refreshedAt, vo.getModelCatalogLastSuccessfulAt());
    }

    @Test
    void launchOptionsKeepsTheAutoDefaultWhenTheCatalogDropsThePreferredModel() {
        when(modelCatalogService.read(WORKSPACE, "qoder")).thenReturn(new ProviderModelCatalogVO("qoder",
                List.of(new ProviderModelCatalogItemVO("auto", "Auto (default)"),
                        new ProviderModelCatalogItemVO("ultimate", "Ultimate")), null));

        ExecutorLaunchOptionsVO vo = service.launchOptions(WORKSPACE, "QODER_CLI");

        assertEquals("auto", vo.getDefaultModel());
        assertEquals("auto", vo.getDefaultCreateModel());
        assertEquals("medium", vo.getDefaultReasoningEffort());
    }

    @Test
    void launchOptionsUsesTheUltimateReasoningEffortWhenOnlyUltimateIsOffered() {
        when(modelCatalogService.read(WORKSPACE, "qoder")).thenReturn(new ProviderModelCatalogVO("qoder",
                List.of(new ProviderModelCatalogItemVO("ultimate", "Ultimate")), null));

        ExecutorLaunchOptionsVO vo = service.launchOptions(WORKSPACE, "QODER_CLI");

        assertEquals("ultimate", vo.getDefaultModel());
        assertEquals("high", vo.getDefaultReasoningEffort());
    }

    @Test
    void launchOptionsSurvivesAnUnavailableCatalog() {
        when(modelCatalogService.read(WORKSPACE, "qoder")).thenThrow(new IllegalStateException("redis down"));

        ExecutorLaunchOptionsVO vo = assertDoesNotThrow(() -> service.launchOptions(WORKSPACE, "QODER_CLI"));

        assertEquals(ExecutorLaunchOptionsService.fallbackModels(), vo.getModels());
        assertNull(vo.getModelCatalogLastSuccessfulAt());
    }

    @Test
    void modelsFallsBackWhenTheCatalogReadFails() {
        when(modelCatalogService.read(WORKSPACE, "qoder")).thenThrow(new IllegalStateException("redis down"));

        assertEquals(ExecutorLaunchOptionsService.fallbackModels(), service.models(WORKSPACE, "qoder"));
    }

    @Test
    void aCatalogSnapshotWithoutModelsKeepsTheFallbackList() {
        when(modelCatalogService.read(WORKSPACE, "qoder")).thenReturn(new ProviderModelCatalogVO("qoder", null, new Date()));

        assertEquals(ExecutorLaunchOptionsService.fallbackModels(), service.models(WORKSPACE, "qoder"));
    }

    @Test
    void anAbsentCatalogServiceStillOffersTheFallbackList() {
        ExecutorLaunchOptionsService withoutCatalog = new ExecutorLaunchOptionsService(null);

        assertEquals(ExecutorLaunchOptionsService.fallbackModels(), withoutCatalog.models(WORKSPACE, "qoder"));
        ExecutorLaunchOptionsVO vo = withoutCatalog.launchOptions(WORKSPACE, "QODER_CLI");
        assertEquals(ExecutorLaunchOptionsService.fallbackModels(), vo.getModels());
        assertEquals("qmodel_latest", vo.getDefaultModel());
        assertNull(vo.getModelCatalogLastSuccessfulAt());
    }

    @Test
    void launchOptionsRejectsClientKindsTheCreateFormHides() {
        for (String clientKind : new String[]{"CLAUDE_CODE", "CODEX_CLI", "CURSOR_CLI", "QODER_WEB", null, " "}) {
            BizException ex = assertThrows(BizException.class, () -> service.launchOptions(WORKSPACE, clientKind),
                    String.valueOf(clientKind));
            assertEquals("27003", ex.getCode(), String.valueOf(clientKind));
            assertTrue(ex.getMessage().contains("clientKind 仅支持 QODER_CLI/QODER_CN_CLI/WORKBUDDY_CLI"), ex.getMessage());
        }
        verify(modelCatalogService, never()).read(anyLong(), anyString());
    }

    @Test
    void launchOptionsAlwaysOffersTheSameMemoryReasoningAndContextChoices() {
        when(modelCatalogService.read(anyLong(), anyString())).thenReturn(new ProviderModelCatalogVO("qoder", List.of(), null));

        ExecutorLaunchOptionsVO vo = service.launchOptions(WORKSPACE, "QODER_CLI");

        assertEquals(List.of("platform", "provider-local", "none"), values(vo.getMemoryModes()));
        assertEquals(List.of("1000000", "400000", "260000"), values(vo.getContextWindows()));
        assertEquals(List.of("max", "xhigh", "high", "medium", "low", "none"), values(vo.getReasoningEfforts()));
        assertEquals("平台记忆（推荐）", vo.getMemoryModes().get(0).getLabel());
        assertEquals("1M", vo.getContextWindows().get(0).getLabel());
        assertEquals("极高", vo.getReasoningEfforts().get(1).getLabel());
    }

    @Test
    void creatableClientKindsExposeQoderFamilyAndWorkBuddyCli() {
        assertEquals(List.of("QODER_CLI", "QODER_CN_CLI", "WORKBUDDY_CLI"),
                ExecutorLaunchOptionsService.creatableClientKindValues());
        assertEquals(List.of("Qoder CLI", "Qoder CLI CN", "WorkBuddy CLI"),
                ExecutorLaunchOptionsService.creatableClientKinds().stream()
                        .map(SelectOptionVO::getLabel).toList());
        assertEquals("国际版 Qoder CLI 执行器",
                ExecutorLaunchOptionsService.creatableClientKinds().get(0).getDescription());
        assertEquals("WorkBuddy CLI 执行器",
                ExecutorLaunchOptionsService.creatableClientKinds().get(2).getDescription());
    }

    @Test
    void workBuddyLaunchOptionsExposeCliModelsAndEffortLevelsWithoutContextWindows() {
        ExecutorLaunchOptionsVO vo = service.launchOptions(WORKSPACE, "workbuddy_cli");

        assertEquals("WORKBUDDY_CLI", vo.getClientKind());
        assertEquals("workbuddy", vo.getProvider());
        assertEquals(List.of("auto", "deepseek-v3-2-volc", "glm-5.0", "glm-5.0-turbo", "glm-5.1", "glm-5v-turbo",
                "kimi-k2.5", "minimax-m2.7", "glm-4.7", "deepseek-v4.1-flash", "glm-5.3-flash", "hy4.1-flash",
                "minimax-m3.1-flash", "mimo-v2.6-pro", "kimi-k3.2-flash", "deepseek-v4.1-flash-paid",
                "glm-5.3-flash-paid", "hy4.1-flash-paid"), values(vo.getModels()));
        assertEquals("自动（默认）", vo.getModels().get(0).getLabel());
        assertEquals("glm-5.1", vo.getModels().stream().filter(m -> "glm-5.1".equals(m.getValue()))
                .findFirst().orElseThrow().getLabel());
        assertEquals(List.of("minimal", "low", "medium", "high", "xhigh", "max", "ultracode"),
                values(vo.getReasoningEfforts()));
        assertEquals("最低", vo.getReasoningEfforts().get(0).getLabel());
        assertTrue(vo.getContextWindows().isEmpty());
        assertEquals("auto", vo.getDefaultModel());
        assertEquals("auto", vo.getDefaultCreateModel());
        assertEquals("medium", vo.getDefaultReasoningEffort());
        assertNull(vo.getDefaultContextWindow());
        assertEquals("platform", vo.getDefaultMemoryMode());
        assertEquals(List.of("platform", "provider-local", "none"),
                values(vo.getMemoryModes()));
        assertNull(vo.getModelCatalogLastSuccessfulAt());
        verify(modelCatalogService, never()).read(anyLong(), anyString());
    }

    @Test
    void workBuddyModelsCanBeConfiguredAndAlwaysKeepAutoFirst() {
        ExecutorLaunchOptionsService custom =
                new ExecutorLaunchOptionsService(modelCatalogService, " glm-5.1 , glm-5.1 , future-model ");
        assertEquals(List.of("auto", "glm-5.1", "future-model"), values(custom.models(WORKSPACE, "workbuddy")));

        ExecutorLaunchOptionsService blank =
                new ExecutorLaunchOptionsService(modelCatalogService, "  ");
        assertEquals(values(new ExecutorLaunchOptionsService(modelCatalogService).models(WORKSPACE, "workbuddy")),
                values(blank.models(WORKSPACE, "workbuddy")));
    }

    @Test
    void workBuddyReasoningEffortDefaultsToMediumAndRejectsUnknownLevels() {
        assertEquals("medium", service.resolveWorkbuddyReasoningEffort(null));
        assertEquals("medium", service.resolveWorkbuddyReasoningEffort("  "));
        assertEquals("minimal", service.resolveWorkbuddyReasoningEffort(" minimal "));
        assertEquals("max", service.resolveWorkbuddyReasoningEffort("max"));
        assertEquals("ultracode", service.resolveWorkbuddyReasoningEffort(" ultracode "));

        BizException none = assertThrows(BizException.class, () -> service.resolveWorkbuddyReasoningEffort("none"));
        assertEquals("27003", none.getCode());
        assertThrows(BizException.class, () -> service.resolveWorkbuddyReasoningEffort("ultra"));
    }

    @Test
    void providerHelpersClassifyWorkBuddyAsModelConfigurableOnly() {
        assertTrue(ExecutorLaunchOptionsService.isWorkbuddy("workbuddy"));
        assertFalse(ExecutorLaunchOptionsService.isWorkbuddy("qoder"));
        assertTrue(ExecutorLaunchOptionsService.supportsModelOptions("workbuddy"));
        assertTrue(ExecutorLaunchOptionsService.supportsModelOptions("qoder"));
        assertTrue(ExecutorLaunchOptionsService.supportsModelOptions("qodercn"));
        assertFalse(ExecutorLaunchOptionsService.supportsModelOptions("claude"));
        assertFalse(ExecutorLaunchOptionsService.isQoderFamily("workbuddy"));

        // Model ids are syntactic only: the gateway decides availability at dispatch time.
        assertTrue(ExecutorLaunchOptionsService.isValidWorkbuddyModelId("deepseek-v4.1-flash"));
        assertTrue(ExecutorLaunchOptionsService.isValidWorkbuddyModelId("team/private-model_x9:2"));
        assertFalse(ExecutorLaunchOptionsService.isValidWorkbuddyModelId("bad model!"));
        assertFalse(ExecutorLaunchOptionsService.isValidWorkbuddyModelId("bad\nmodel"));
        assertFalse(ExecutorLaunchOptionsService.isValidWorkbuddyModelId(null));
        assertFalse(ExecutorLaunchOptionsService.isValidWorkbuddyModelId("x".repeat(201)));
    }

    @Test
    void fallbackModelsMatchThePageList() {
        assertEquals(List.of("auto", "ultimate", "performance", "efficient", "lite", "qmodel_38max",
                        "qfmodel", "qmodel_latest", "qmodel", "kmodel_latest", "kmodel", "gmodel",
                        "gfmodel", "dmodel", "dfmodel", "mmodel"),
                values(ExecutorLaunchOptionsService.fallbackModels()));
        assertEquals("Qwen3.7-Max", ExecutorLaunchOptionsService.fallbackModels().get(7).getLabel());
    }

    @Test
    void resolveProviderMapsEveryKnownClientKind() {
        assertEquals("qoder", ExecutorLaunchOptionsService.resolveProvider("QODER_CLI"));
        assertEquals("qodercn", ExecutorLaunchOptionsService.resolveProvider("QODER_CN_CLI"));
        assertEquals("workbuddy", ExecutorLaunchOptionsService.resolveProvider("WORKBUDDY_CLI"));
        assertEquals("workbuddy", ExecutorLaunchOptionsService.resolveProvider(" workbuddy_cli "));
        assertEquals("claude", ExecutorLaunchOptionsService.resolveProvider("CLAUDE_CODE"));
        assertEquals("codex", ExecutorLaunchOptionsService.resolveProvider("CODEX_CLI"));
        assertEquals("cursor", ExecutorLaunchOptionsService.resolveProvider("CURSOR_CLI"));
        assertEquals("claude", ExecutorLaunchOptionsService.resolveProvider("UNKNOWN"));
        assertEquals("claude", ExecutorLaunchOptionsService.resolveProvider(null));
    }

    @Test
    void clientKindHelpersCanonicalizeAndClassify() {
        assertEquals("QODER_CLI", ExecutorLaunchOptionsService.canonicalClientKind(" qoder_cli "));
        assertNull(ExecutorLaunchOptionsService.canonicalClientKind("QODER_WEB"));
        assertNull(ExecutorLaunchOptionsService.canonicalClientKind(null));
        assertTrue(ExecutorLaunchOptionsService.isCreatableClientKind("Qoder_Cn_Cli"));
        assertTrue(ExecutorLaunchOptionsService.isCreatableClientKind("workbuddy_cli"));
        assertFalse(ExecutorLaunchOptionsService.isCreatableClientKind("CLAUDE_CODE"));
        assertTrue(ExecutorLaunchOptionsService.isQoderFamily("qoder"));
        assertTrue(ExecutorLaunchOptionsService.isQoderFamily("qodercn"));
        assertFalse(ExecutorLaunchOptionsService.isQoderFamily("claude"));
        assertFalse(ExecutorLaunchOptionsService.isQoderFamily("workbuddy"));
    }

    @Test
    void modelsReturnsNothingForProvidersWithoutAModelCatalog() {
        assertEquals(List.of(), service.models(WORKSPACE, "claude"));
        assertEquals(List.of("auto", "deepseek-v3-2-volc", "glm-5.0", "glm-5.0-turbo", "glm-5.1", "glm-5v-turbo",
                "kimi-k2.5", "minimax-m2.7", "glm-4.7", "deepseek-v4.1-flash", "glm-5.3-flash", "hy4.1-flash",
                "minimax-m3.1-flash", "mimo-v2.6-pro", "kimi-k3.2-flash", "deepseek-v4.1-flash-paid",
                "glm-5.3-flash-paid", "hy4.1-flash-paid"), values(service.models(WORKSPACE, "workbuddy")));
        verify(modelCatalogService, never()).read(anyLong(), anyString());
    }

    @Test
    void resolveMemoryModeAppliesThePageDefaultAndRejectsUnknownValues() {
        assertEquals("platform", service.resolveMemoryMode(null));
        assertEquals("platform", service.resolveMemoryMode("  "));
        assertEquals("none", service.resolveMemoryMode(" none "));
        assertEquals("provider-local", service.resolveMemoryMode("provider-local"));

        BizException ex = assertThrows(BizException.class, () -> service.resolveMemoryMode("hybrid"));
        assertEquals("27003", ex.getCode());
        assertEquals("memoryMode 仅支持 platform/provider-local/none", ex.getMessage());
    }

    @Test
    void liveCatalogIsNullForProvidersWithoutAModelCatalog() {
        assertNull(service.liveCatalog(WORKSPACE, "claude"));
        assertNull(service.liveCatalog(WORKSPACE, null));
        verify(modelCatalogService, never()).read(anyLong(), anyString());
    }

    @Test
    void liveCatalogIsNullUntilRedisHoldsUsableIds() {
        when(modelCatalogService.read(WORKSPACE, "qoder")).thenReturn(new ProviderModelCatalogVO("qoder", List.of(), null));
        assertNull(service.liveCatalog(WORKSPACE, "qoder"));

        when(modelCatalogService.read(WORKSPACE, "qoder")).thenReturn(new ProviderModelCatalogVO("qoder", null, new Date()));
        assertNull(service.liveCatalog(WORKSPACE, "qoder"));

        when(modelCatalogService.read(WORKSPACE, "qodercn")).thenReturn(new ProviderModelCatalogVO("qodercn",
                java.util.Arrays.asList(new ProviderModelCatalogItemVO("  ", "blank"), null), null));
        assertNull(service.liveCatalog(WORKSPACE, "qodercn"));
    }

    @Test
    void liveCatalogIsNullWhenTheCatalogStoreIsUnavailable() {
        when(modelCatalogService.read(WORKSPACE, "qoder")).thenThrow(new IllegalStateException("redis down"));

        assertNull(service.liveCatalog(WORKSPACE, "qoder"));
    }

    @Test
    void liveCatalogReturnsTheSnapshotTheServerResolvesAgainst() {
        Date refreshedAt = new Date(1_800_000_000_000L);
        when(modelCatalogService.read(WORKSPACE, "qodercn")).thenReturn(new ProviderModelCatalogVO("qodercn",
                List.of(new ProviderModelCatalogItemVO("qmodel_latest", "Qwen3.7-Max")), refreshedAt));

        ProviderModelCatalogVO catalog = service.liveCatalog(WORKSPACE, "qodercn");

        assertNotNull(catalog);
        assertEquals("qodercn", catalog.getProvider());
        assertEquals(refreshedAt, catalog.getLastSuccessfulAt());
        assertEquals(List.of("qmodel_latest"),
                catalog.getModels().stream().map(ProviderModelCatalogItemVO::getId).toList());
    }

    @Test
    void liveModelIdsReturnsTheCatalogOrderAndSkipsUnusableEntries() {
        when(modelCatalogService.read(WORKSPACE, "qodercn")).thenReturn(new ProviderModelCatalogVO("qodercn",
                java.util.Arrays.asList(new ProviderModelCatalogItemVO("qmodel_latest", "Qwen3.7-Max"),
                        new ProviderModelCatalogItemVO("  ", "blank"),
                        null,
                        new ProviderModelCatalogItemVO("lite", null)), new Date()));

        assertEquals(List.of("qmodel_latest", "lite"), service.liveModelIds(WORKSPACE, "qodercn"));
    }

    @Test
    void liveModelIdsIsEmptyRatherThanFallingBackToTheBuiltinList() {
        assertEquals(List.of(), service.liveModelIds(WORKSPACE, "claude"));
        assertEquals(List.of(), service.liveModelIds(WORKSPACE, null));
        verify(modelCatalogService, never()).read(anyLong(), anyString());

        when(modelCatalogService.read(WORKSPACE, "qoder")).thenReturn(new ProviderModelCatalogVO("qoder", List.of(), null));
        assertEquals(List.of(), service.liveModelIds(WORKSPACE, "qoder"));

        when(modelCatalogService.read(WORKSPACE, "qoder")).thenThrow(new IllegalStateException("redis down"));
        assertEquals(List.of(), service.liveModelIds(WORKSPACE, "qoder"));
    }

    @Test
    void resolveContextWindowAppliesThePageDefaultAndRejectsUnknownValues() {
        assertEquals("260000", service.resolveContextWindow(null));
        assertEquals("1000000", service.resolveContextWindow("1000000"));

        BizException ex = assertThrows(BizException.class, () -> service.resolveContextWindow("128000"));
        assertEquals("27003", ex.getCode());
        assertEquals("contextWindow 仅支持 1000000/400000/260000", ex.getMessage());
    }

    @Test
    void resolveReasoningEffortDependsOnTheSelectedModel() {
        assertEquals("medium", service.resolveReasoningEffort("qmodel_latest", null));
        assertEquals("high", service.resolveReasoningEffort("ultimate", " "));
        assertEquals("xhigh", service.resolveReasoningEffort("auto", "xhigh"));

        BizException ex = assertThrows(BizException.class, () -> service.resolveReasoningEffort("auto", "ultra"));
        assertEquals("27003", ex.getCode());
        assertEquals("reasoningEffort 仅支持 max/xhigh/high/medium/low/none", ex.getMessage());
    }

    @Test
    void chooseModelMirrorsThePageSelectionRules() {
        List<SelectOptionVO> models = List.of(SelectOptionVO.of("ultimate", "Ultimate"),
                SelectOptionVO.of("auto", "Auto"), SelectOptionVO.of("lite", "Lite"));

        assertEquals("lite", ExecutorLaunchOptionsService.chooseModel(models, "lite"));
        assertEquals("auto", ExecutorLaunchOptionsService.chooseModel(models, "gpt-5"));
        assertEquals("ultimate", ExecutorLaunchOptionsService.chooseModel(
                List.of(SelectOptionVO.of("ultimate", "Ultimate")), null));
        assertEquals("auto", ExecutorLaunchOptionsService.chooseModel(List.of(), "auto"));
    }

    @Test
    void theSameClientKindReadsEachWorkspaceCatalogIndependently() {
        when(modelCatalogService.read(100L, "qoder")).thenReturn(new ProviderModelCatalogVO("qoder",
                List.of(new ProviderModelCatalogItemVO("auto", "Auto (default)")), new Date(1L)));
        when(modelCatalogService.read(200L, "qoder")).thenReturn(new ProviderModelCatalogVO("qoder",
                List.of(new ProviderModelCatalogItemVO("auto", "Auto (default)"),
                        new ProviderModelCatalogItemVO("ultimate", "Ultimate")), new Date(2L)));

        ExecutorLaunchOptionsVO restricted = service.launchOptions(100L, "QODER_CLI");
        ExecutorLaunchOptionsVO complete = service.launchOptions(200L, "QODER_CLI");

        assertEquals(List.of("auto"), values(restricted.getModels()));
        assertEquals(List.of("auto", "ultimate"), values(complete.getModels()));
        assertEquals(List.of("auto"), service.liveModelIds(100L, "qoder"));
        assertEquals(List.of("auto", "ultimate"), service.liveModelIds(200L, "qoder"));
        assertEquals(List.of("auto"), values(service.models(100L, "qoder")));
        assertEquals(List.of("auto", "ultimate"), values(service.models(200L, "qoder")));
        verify(modelCatalogService, never()).read(200L, "qodercn");
    }

    @Test
    void aWorkspaceWithoutASnapshotGetsTheBuiltinFallbackNotAnotherWorkspacesList() {
        when(modelCatalogService.read(200L, "qoder")).thenReturn(new ProviderModelCatalogVO("qoder",
                List.of(new ProviderModelCatalogItemVO("ultimate", "Ultimate")), new Date()));
        // Workspace 100 has no snapshot at all.
        when(modelCatalogService.read(100L, "qoder"))
                .thenReturn(new ProviderModelCatalogVO("qoder", List.of(), null));

        assertEquals(ExecutorLaunchOptionsService.fallbackModels(), service.models(100L, "qoder"));
        assertEquals(List.of(), service.liveModelIds(100L, "qoder"));
        assertEquals(List.of("ultimate"), service.liveModelIds(200L, "qoder"));
    }

    private static List<String> values(List<SelectOptionVO> options) {
        return options.stream().map(SelectOptionVO::getValue).toList();
    }
}
