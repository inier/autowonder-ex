package com.aliyun.autowonder.ai.engine;

import java.util.Locale;

/**
 * Agent CLI families the platform's internal AI features can drive.
 *
 * <p>Claude Code, Qoder CLI and WorkBuddy CLI (the bundled {@code codebuddy} CLI) all expose a headless
 * {@code -p} / {@code stream-json} mode, so they share one invocation shape with a few provider-specific
 * differences captured here. The executor dispatch runtime is a separate component and is not configured by this
 * enum.
 */
public enum CliProvider {

    CLAUDE("claude", "claude", "--allowedTools", false, true),
    QODER("qoder", "qodercli", "--allowed-tools", true, false),
    QODER_CN("qoder-cn", "qoderclicn", "--allowed-tools", true, false),
    WORKBUDDY("workbuddy", "codebuddy", "--allowedTools", true, false);

    private final String propertyValue;
    private final String defaultBinary;
    private final String allowedToolsFlag;
    private final boolean supportsModelFlag;
    private final boolean isolatesHome;

    CliProvider(String propertyValue, String defaultBinary, String allowedToolsFlag, boolean supportsModelFlag,
            boolean isolatesHome) {
        this.propertyValue = propertyValue;
        this.defaultBinary = defaultBinary;
        this.allowedToolsFlag = allowedToolsFlag;
        this.supportsModelFlag = supportsModelFlag;
        this.isolatesHome = isolatesHome;
    }

    public String propertyValue() {
        return propertyValue;
    }

    public String defaultBinary() {
        return defaultBinary;
    }

    public String allowedToolsFlag() {
        return allowedToolsFlag;
    }

    /** Whether the provider accepts {@code --model} (Claude Code is configured through ANTHROPIC_MODEL instead). */
    public boolean supportsModelFlag() {
        return supportsModelFlag;
    }

    /** Only the historical Claude invocation keeps overriding HOME to the working directory. */
    public boolean isolatesHome() {
        return isolatesHome;
    }

    /** Parses a configured provider name; returns null when blank, rejects unknown names instead of guessing. */
    public static CliProvider parse(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        return switch (value.trim().toLowerCase(Locale.ROOT)) {
            case "claude", "claude-code" -> CLAUDE;
            case "qoder", "qoder-cli", "qodercli" -> QODER;
            case "qoder-cn", "qoder_cn", "qodercn", "qoderclicn" -> QODER_CN;
            case "workbuddy", "workbuddy-cli", "workbuddycli", "codebuddy", "codebuddy-code", "cbc" -> WORKBUDDY;
            default -> throw new IllegalArgumentException(
                    "Unsupported autowonder.ai.cli-provider: " + value + " (expected claude, qoder, qoder-cn or workbuddy)");
        };
    }

    /** Infers a provider from an explicitly configured binary path when no provider property is set. */
    public static CliProvider inferFromBinary(String binary) {
        if (binary == null || binary.isBlank()) {
            return CLAUDE;
        }
        String normalized = binary.trim().toLowerCase(Locale.ROOT).replace('\\', '/');
        String name = normalized.substring(normalized.lastIndexOf('/') + 1);
        if (name.contains("qoderclicn")) {
            return QODER_CN;
        }
        if (name.contains("qoder")) {
            return QODER;
        }
        if (name.contains("codebuddy") || name.contains("workbuddy")) {
            return WORKBUDDY;
        }
        return CLAUDE;
    }
}
