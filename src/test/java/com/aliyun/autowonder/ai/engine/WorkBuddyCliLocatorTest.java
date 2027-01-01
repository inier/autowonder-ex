package com.aliyun.autowonder.ai.engine;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class WorkBuddyCliLocatorTest {

    @Test
    void explicitPathWins(@TempDir Path home) {
        String located = WorkBuddyCliLocator.locate("D:/custom/codebuddy",
                Map.of("WORKBUDDY_CLI_PATH", "D:/env/codebuddy"), "Windows 11", home, home);

        assertEquals("D:/custom/codebuddy", located);
    }

    @Test
    void environmentVariableIsUsedBeforeDiscovery(@TempDir Path home) {
        String located = WorkBuddyCliLocator.locate(null,
                Map.of("CODEBUDDY_CLI_PATH", "D:/env/codebuddy"), "Windows 11", home, home);

        assertEquals("D:/env/codebuddy", located);
    }

    @Test
    void windowsInstallPicksTheNewestVersionDirectory(@TempDir Path localAppData) throws Exception {
        Path oldCli = localAppData.resolve("Programs/WorkBuddy/versions/5.9.0/resources/app.asar.unpacked/cli/bin/codebuddy");
        Path newCli = localAppData.resolve("Programs/WorkBuddy/versions/5.13.2/resources/app.asar.unpacked/cli/bin/codebuddy");
        Files.createDirectories(oldCli.getParent());
        Files.createDirectories(newCli.getParent());
        Files.writeString(oldCli, "#!/usr/bin/env node\n");
        Files.writeString(newCli, "#!/usr/bin/env node\n");

        String located = WorkBuddyCliLocator.locate(null, Map.of(), "Windows 11", localAppData, localAppData);

        assertEquals(newCli.toString(), located);
    }

    @Test
    void windowsPathEntryIsFound(@TempDir Path dir) throws Exception {
        Path shim = dir.resolve("codebuddy.cmd");
        Files.writeString(shim, "@echo off\n");

        String located = WorkBuddyCliLocator.locate(null,
                Map.of("Path", dir.toString()), "Windows 11", dir, dir);

        assertEquals(shim.toString(), located);
    }

    @Test
    void fallsBackToPathResolutionWhenNothingIsInstalled(@TempDir Path home) {
        String located = WorkBuddyCliLocator.locate(null, Map.of(), "Linux", home, null);

        assertEquals("codebuddy", located);
    }
}
