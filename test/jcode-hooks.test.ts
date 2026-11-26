import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installSessionStartHooks } from "axi-sdk-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeJcodeConfigUpdate,
  formatJcodeHookCommand,
  installJcodeSessionStartHook,
  resolveJcodeConfigPath,
  resolveJcodeHookCommand,
} from "../src/jcode-hooks.js";

const tmpDirs: string[] = [];

function makeTmpDir(prefix = "tasks-axi-jcode-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("resolveJcodeConfigPath", () => {
  it("targets $JCODE_HOME/config.toml when JCODE_HOME is set", () => {
    const dir = makeTmpDir();
    expect(
      resolveJcodeConfigPath({
        homeDir: "/unused/home",
        env: { JCODE_HOME: dir },
      }),
    ).toBe(join(dir, "config.toml"));
  });

  it("defaults to ~/.jcode/config.toml when JCODE_HOME is unset or blank", () => {
    expect(
      resolveJcodeConfigPath({
        homeDir: "/home/tester",
        env: {},
      }),
    ).toBe(join("/home/tester", ".jcode", "config.toml"));

    expect(
      resolveJcodeConfigPath({
        homeDir: "/home/tester",
        env: { JCODE_HOME: "   " },
      }),
    ).toBe(join("/home/tester", ".jcode", "config.toml"));
  });
});

describe("resolveJcodeHookCommand", () => {
  it("quotes paths with spaces for Jcode shell-style command parsing", () => {
    expect(formatJcodeHookCommand("tasks-axi")).toBe("tasks-axi");
    expect(formatJcodeHookCommand("/usr/local/bin/tasks-axi")).toBe(
      "/usr/local/bin/tasks-axi",
    );
    expect(
      formatJcodeHookCommand("/path with spaces/dist/bin/tasks-axi.js"),
    ).toBe('"/path with spaces/dist/bin/tasks-axi.js"');
  });

  it("resolves to portable `tasks-axi` when PATH resolves to the same binary", () => {
    const dir = makeTmpDir();
    const distBinDir = join(dir, "dist", "bin");
    const pathBinDir = join(dir, "bin");
    mkdirSync(distBinDir, { recursive: true });
    mkdirSync(pathBinDir, { recursive: true });

    const target = join(distBinDir, "tasks-axi.js");
    writeFileSync(target, "#!/usr/bin/env node\n", "utf8");
    chmodSync(target, 0o755);
    symlinkSync(target, join(pathBinDir, "tasks-axi"));

    expect(
      resolveJcodeHookCommand({
        execPath: target,
        env: { PATH: pathBinDir },
      }),
    ).toBe("tasks-axi");
  });

  it("falls back to quoted execPath when not on PATH", () => {
    const dir = makeTmpDir("tasks-axi with spaces-");
    const distBinDir = join(dir, "dist", "bin");
    mkdirSync(distBinDir, { recursive: true });
    const target = join(distBinDir, "tasks-axi.js");
    writeFileSync(target, "#!/usr/bin/env node\n", "utf8");

    expect(
      resolveJcodeHookCommand({
        execPath: target,
        env: { PATH: "" },
      }),
    ).toBe(`"${target}"`);
  });
});

describe("computeJcodeConfigUpdate", () => {
  it("creates a fresh [hooks] section for empty content", () => {
    const [updated, changed] = computeJcodeConfigUpdate("", "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe('[hooks]\nsession_start = "tasks-axi"\n');

    const [again, changedAgain] = computeJcodeConfigUpdate(
      updated,
      "tasks-axi",
    );
    expect(changedAgain).toBe(false);
    expect(again).toBe(updated);
  });

  it("appends [hooks] while preserving unrelated TOML sections and comments", () => {
    const existing = [
      "# User Jcode config",
      "[cloud]",
      "local_access_seconds = 86400",
      "",
      "[session]",
      "hibernation_idle_secs = 1800",
      "",
    ].join("\n");

    const [updated, changed] = computeJcodeConfigUpdate(existing, "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe(
      [
        "# User Jcode config",
        "[cloud]",
        "local_access_seconds = 86400",
        "",
        "[session]",
        "hibernation_idle_secs = 1800",
        "",
        "[hooks]",
        'session_start = "tasks-axi"',
        "",
      ].join("\n"),
    );

    const [rerun, changedAgain] = computeJcodeConfigUpdate(
      updated,
      "tasks-axi",
    );
    expect(changedAgain).toBe(false);
    expect(rerun).toBe(updated);
  });

  it("adds session_start inside an existing [hooks] section without clobbering sibling keys or following sections", () => {
    const existing = [
      "[hooks]",
      'turn_end = "~/bin/jcode-turn-notify"',
      "pre_tool_timeout_ms = 5000",
      "",
      "[session]",
      "hibernation_idle_secs = 1800",
      "",
    ].join("\n");

    const [updated, changed] = computeJcodeConfigUpdate(existing, "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe(
      [
        "[hooks]",
        'turn_end = "~/bin/jcode-turn-notify"',
        "pre_tool_timeout_ms = 5000",
        'session_start = "tasks-axi"',
        "",
        "[session]",
        "hibernation_idle_secs = 1800",
        "",
      ].join("\n"),
    );

    const [, changedAgain] = computeJcodeConfigUpdate(updated, "tasks-axi");
    expect(changedAgain).toBe(false);
  });

  it("replaces an empty string session_start while keeping its inline comment", () => {
    const existing = '[hooks]\nsession_start = "" # observer\n';
    const [updated, changed] = computeJcodeConfigUpdate(existing, "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe('[hooks]\nsession_start = "tasks-axi" # observer\n');

    const [rerun, changedAgain] = computeJcodeConfigUpdate(
      updated,
      "tasks-axi",
    );
    expect(changedAgain).toBe(false);
    expect(rerun).toBe(updated);
  });

  it("merges into an existing string session_start by promoting to a TOML array", () => {
    const existing = [
      "[hooks]",
      'session_start = "~/bin/jcode-event-log" # existing observer',
      'turn_end = "~/bin/jcode-turn-notify"',
      "",
    ].join("\n");

    const [updated, changed] = computeJcodeConfigUpdate(existing, "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe(
      [
        "[hooks]",
        'session_start = ["~/bin/jcode-event-log", "tasks-axi"] # existing observer',
        'turn_end = "~/bin/jcode-turn-notify"',
        "",
      ].join("\n"),
    );

    const [rerun, changedAgain] = computeJcodeConfigUpdate(
      updated,
      "tasks-axi",
    );
    expect(changedAgain).toBe(false);
    expect(rerun).toBe(updated);
  });

  it("merges into an existing single-quoted literal string session_start", () => {
    const existing = "[hooks]\nsession_start = '~/bin/jcode-event-log'\n";
    const [updated, changed] = computeJcodeConfigUpdate(existing, "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe(
      '[hooks]\nsession_start = ["~/bin/jcode-event-log", "tasks-axi"]\n',
    );
  });

  it("merges into an existing single-line array session_start and is idempotent on rerun", () => {
    const existing = [
      "[hooks]",
      `session_start = ["~/bin/first", '~/bin/second']`,
      "",
    ].join("\n");

    const [updated, changed] = computeJcodeConfigUpdate(existing, "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe(
      [
        "[hooks]",
        'session_start = ["~/bin/first", "~/bin/second", "tasks-axi"]',
        "",
      ].join("\n"),
    );

    const [rerun, changedAgain] = computeJcodeConfigUpdate(
      updated,
      "tasks-axi",
    );
    expect(changedAgain).toBe(false);
    expect(rerun).toBe(updated);
  });

  it("merges into an existing multi-line array session_start and preserves multi-line arrays already containing tasks-axi", () => {
    const existing = [
      "[hooks]",
      "session_start = [",
      '  "~/bin/first", # keep me',
      "  '~/bin/second',",
      "]",
      'turn_end = "~/bin/done"',
      "",
    ].join("\n");

    const [updated, changed] = computeJcodeConfigUpdate(existing, "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe(
      [
        "[hooks]",
        'session_start = ["~/bin/first", "~/bin/second", "tasks-axi"]',
        'turn_end = "~/bin/done"',
        "",
      ].join("\n"),
    );

    const alreadyInstalledMultiline = [
      "[hooks]",
      "session_start = [",
      '  "~/bin/first",',
      '  "tasks-axi",',
      "]",
      "",
    ].join("\n");

    const [untouched, changedUntouched] = computeJcodeConfigUpdate(
      alreadyInstalledMultiline,
      "tasks-axi",
    );
    expect(changedUntouched).toBe(false);
    expect(untouched).toBe(alreadyInstalledMultiline);
  });

  it("updates a stale managed tasks-axi entry in place without touching unrelated hooks", () => {
    const existing = [
      "[hooks]",
      'session_start = ["~/bin/my-tasks-axi-wrapper", "/old/path/dist/bin/tasks-axi.js", "/older/bin/tasks-axi"]',
      "",
    ].join("\n");

    const [updated, changed] = computeJcodeConfigUpdate(existing, "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe(
      [
        "[hooks]",
        'session_start = ["~/bin/my-tasks-axi-wrapper", "tasks-axi"]',
        "",
      ].join("\n"),
    );
  });

  it("ignores fake [hooks] headers inside multiline strings in unrelated sections", () => {
    const existing = [
      "[prompt]",
      'template = """',
      "[hooks]",
      'session_start = "fake"',
      '"""',
      "",
    ].join("\n");

    const [updated, changed] = computeJcodeConfigUpdate(existing, "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe(
      `${existing}\n[hooks]\nsession_start = "tasks-axi"\n`,
    );
  });

  it("supports root-level dotted hooks.session_start and preserves CRLF line endings", () => {
    const existing = 'hooks.session_start = "~/bin/one"\r\n[session]\r\nx = 1\r\n';
    const [updated, changed] = computeJcodeConfigUpdate(existing, "tasks-axi");
    expect(changed).toBe(true);
    expect(updated).toBe(
      'hooks.session_start = ["~/bin/one", "tasks-axi"]\r\n[session]\r\nx = 1\r\n',
    );
  });

  it("throws on malformed or non-string session_start values instead of clobbering", () => {
    expect(() =>
      computeJcodeConfigUpdate("[hooks]\nsession_start = 42\n", "tasks-axi"),
    ).toThrow(/expected a string or array of strings/i);

    expect(() =>
      computeJcodeConfigUpdate(
        '[hooks]\nsession_start = ["unterminated\n',
        "tasks-axi",
      ),
    ).toThrow(/unterminated/i);
  });
});

describe("installJcodeSessionStartHook", () => {
  it("creates $JCODE_HOME/config.toml on fresh install and is idempotent on rerun", () => {
    const jcodeHome = join(makeTmpDir(), "nested-jcode");
    const configPath = join(jcodeHome, "config.toml");
    const onError = vi.fn();

    installJcodeSessionStartHook({
      env: { JCODE_HOME: jcodeHome },
      command: "tasks-axi",
      onError,
    });

    expect(onError).not.toHaveBeenCalled();
    expect(readFileSync(configPath, "utf8")).toBe(
      '[hooks]\nsession_start = "tasks-axi"\n',
    );

    installJcodeSessionStartHook({
      env: { JCODE_HOME: jcodeHome },
      command: "tasks-axi",
      onError,
    });

    expect(onError).not.toHaveBeenCalled();
    expect(readFileSync(configPath, "utf8")).toBe(
      '[hooks]\nsession_start = "tasks-axi"\n',
    );
  });

  it("does not double-quote paths containing spaces when resolving from execPath", () => {
    const jcodeHome = makeTmpDir();
    const binParent = makeTmpDir("tasks-axi path with spaces-");
    const distBinDir = join(binParent, "dist", "bin");
    mkdirSync(distBinDir, { recursive: true });
    const execPath = join(distBinDir, "tasks-axi.js");
    writeFileSync(execPath, "#!/usr/bin/env node\n", "utf8");

    const onError = vi.fn();
    installJcodeSessionStartHook({
      env: { JCODE_HOME: jcodeHome, PATH: "" },
      execPath,
      onError,
    });

    expect(onError).not.toHaveBeenCalled();
    expect(readFileSync(join(jcodeHome, "config.toml"), "utf8")).toBe(
      `[hooks]\nsession_start = ${JSON.stringify(`"${execPath}"`)}\n`,
    );
  });

  it("skips installation when execPath does not match the Node AXI install policy", () => {
    const jcodeHome = makeTmpDir();
    const onError = vi.fn();

    installJcodeSessionStartHook({
      env: { JCODE_HOME: jcodeHome },
      execPath: "/repo/bin/tasks-axi.ts",
      onError,
    });

    expect(onError).not.toHaveBeenCalled();
    expect(() => readFileSync(join(jcodeHome, "config.toml"), "utf8")).toThrow();
  });

  it("registers the same command as axi-sdk-js SessionStart hooks for a built entrypoint", () => {
    const homeDir = makeTmpDir();
    const jcodeHome = makeTmpDir();
    const binParent = makeTmpDir();
    const distBinDir = join(binParent, "dist", "bin");
    mkdirSync(distBinDir, { recursive: true });
    const execPath = join(distBinDir, "tasks-axi.js");
    writeFileSync(execPath, "#!/usr/bin/env node\n", "utf8");

    const errors: string[] = [];
    installSessionStartHooks({
      homeDir,
      execPath,
      onError: (msg) => errors.push(msg),
    });
    installJcodeSessionStartHook({
      homeDir,
      env: { JCODE_HOME: jcodeHome, PATH: process.env.PATH },
      execPath,
      onError: (msg) => errors.push(msg),
    });

    expect(errors).toEqual([]);
    const claudeSettings = JSON.parse(
      readFileSync(join(homeDir, ".claude", "settings.json"), "utf8"),
    ) as {
      hooks: { SessionStart: Array<{ hooks: Array<{ command: string }> }> };
    };
    const claudeCommand = claudeSettings.hooks.SessionStart[0].hooks[0].command;
    const jcodeConfig = readFileSync(join(jcodeHome, "config.toml"), "utf8");
    expect(jcodeConfig).toBe(
      `[hooks]\nsession_start = ${JSON.stringify(formatJcodeHookCommand(claudeCommand))}\n`,
    );
  });

  it("reports I/O and parse failures through onError", () => {
    const jcodeHome = makeTmpDir();
    const configPath = join(jcodeHome, "config.toml");
    mkdirSync(configPath, { recursive: true });

    const errors: string[] = [];
    installJcodeSessionStartHook({
      env: { JCODE_HOME: jcodeHome },
      command: "tasks-axi",
      onError: (msg) => errors.push(msg),
    });

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(configPath);
  });
});
