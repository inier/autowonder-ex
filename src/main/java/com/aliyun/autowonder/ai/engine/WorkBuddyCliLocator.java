package com.aliyun.autowonder.ai.engine;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Locates the Claude-Code-compatible CLI bundled with the WorkBuddy desktop app. WorkBuddy ships the
 * {@code codebuddy} entry point under its versioned install resources and does not add it to PATH, so the
 * platform resolves it deterministically instead of relying on the operator's shell.
 */
final class WorkBuddyCliLocator {

    private static final String CLI_RELATIVE = "resources/app.asar.unpacked/cli/bin/codebuddy";

    private WorkBuddyCliLocator() {
    }

    static String locate(String configuredPath, Map<String, String> env, String osName, Path home, Path localAppData) {
        if (configuredPath != null && !configuredPath.isBlank()) {
            return configuredPath.trim();
        }
        for (String key : List.of("WORKBUDDY_CLI_PATH", "CODEBUDDY_CLI_PATH")) {
            String value = env == null ? null : env.get(key);
            if (value != null && !value.isBlank()) {
                return value.trim();
            }
        }
        String onPath = findOnPath(env == null ? Map.of() : env, osName);
        if (onPath != null) {
            return onPath;
        }
        String installed = findInstalled(osName, home == null ? null : home, localAppData);
        if (installed != null) {
            return installed;
        }
        return "codebuddy";
    }

    private static String findOnPath(Map<String, String> env, String osName) {
        boolean windows = isWindows(osName);
        String pathValue = env.get(windows ? "Path" : "PATH");
        if (pathValue == null && windows) {
            pathValue = env.get("PATH");
        }
        if (pathValue == null || pathValue.isBlank()) {
            return null;
        }
        List<String> names = windows
                ? List.of("codebuddy.cmd", "codebuddy.exe", "codebuddy")
                : List.of("codebuddy");
        for (String entry : pathValue.split(java.io.File.pathSeparator)) {
            if (entry == null || entry.isBlank()) {
                continue;
            }
            for (String name : names) {
                try {
                    Path candidate = Paths.get(entry.trim(), name);
                    if (Files.isRegularFile(candidate)) {
                        return candidate.toString();
                    }
                } catch (RuntimeException ignored) {
                    // An invalid PATH entry must not prevent trying the remaining entries.
                }
            }
        }
        return null;
    }

    private static String findInstalled(String osName, Path home, Path localAppData) {
        List<Path> candidates = new ArrayList<>();
        String normalizedOs = osName == null ? "" : osName.toLowerCase(Locale.ROOT);
        if (normalizedOs.contains("win")) {
            if (localAppData != null) {
                Path versions = localAppData.resolve("Programs/WorkBuddy/versions");
                for (Path versionDir : versionDirs(versions)) {
                    candidates.add(versionDir.resolve(CLI_RELATIVE));
                }
            }
        } else if (normalizedOs.contains("mac")) {
            candidates.add(Paths.get("/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy"));
            if (home != null) {
                candidates.add(home.resolve("Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy"));
            }
        } else {
            candidates.add(Paths.get("/opt/WorkBuddy/resources/app.asar.unpacked/cli/bin/codebuddy"));
            if (home != null) {
                candidates.add(home.resolve(".workbuddy/resources/app.asar.unpacked/cli/bin/codebuddy"));
            }
        }
        for (Path candidate : candidates) {
            try {
                if (Files.isRegularFile(candidate)) {
                    return candidate.toString();
                }
            } catch (RuntimeException ignored) {
                // Keep probing the remaining well-known locations.
            }
        }
        return null;
    }

    /** Newest version first; versions without a numeric prefix sort after numeric ones. */
    private static List<Path> versionDirs(Path versionsRoot) {
        if (versionsRoot == null || !Files.isDirectory(versionsRoot)) {
            return List.of();
        }
        try (var stream = Files.list(versionsRoot)) {
            return stream.filter(Files::isDirectory)
                    .sorted((a, b) -> compareVersionKeys(versionKey(b), versionKey(a)))
                    .toList();
        } catch (Exception ignored) {
            return List.of();
        }
    }

    private static int compareVersionKeys(long[] left, long[] right) {
        for (int i = 0; i < left.length; i++) {
            int cmp = Long.compare(left[i], right[i]);
            if (cmp != 0) {
                return cmp;
            }
        }
        return 0;
    }

    private static long[] versionKey(Path dir) {
        String name = dir.getFileName().toString();
        String[] parts = name.split("\\.");
        long[] key = new long[4];
        for (int i = 0; i < key.length; i++) {
            if (i < parts.length) {
                try {
                    key[i] = Long.parseLong(parts[i].replaceAll("[^0-9].*$", ""));
                } catch (NumberFormatException ignored) {
                    key[i] = 0L;
                }
            }
        }
        return key;
    }

    private static boolean isWindows(String osName) {
        return osName != null && osName.toLowerCase(Locale.ROOT).contains("win");
    }
}
