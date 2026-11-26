import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode } from "@toon-format/toon";
import { installSessionStartHooks } from "axi-sdk-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../../src/cli.js";
import { SETUP_HELP, setupCommand } from "../../src/commands/setup.js";

vi.mock("axi-sdk-js", async () => {
  const actual = await vi.importActual<typeof import("axi-sdk-js")>(
    "axi-sdk-js",
  );
  return {
    ...actual,
    installSessionStartHooks: vi.fn(),
  };
});

const installMock = vi.mocked(installSessionStartHooks);
const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tasks-axi-setup-"));
  tmpDirs.push(dir);
  return dir;
}

describe("setup", () => {
  beforeEach(() => {
    installMock.mockReset();
  });

  afterEach(() => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("includes Jcode in setup help", async () => {
    expect(SETUP_HELP).toContain("Claude Code, Codex, OpenCode, and Jcode");

    let out = "";
    await main({
      argv: ["setup", "--help"],
      stdout: { write: (chunk: string) => void (out += chunk) },
    });
    expect(out).toBe(SETUP_HELP);
  });

  it("reports installed with Jcode listed in integrations when hooks install cleanly", async () => {
    const jcodeHome = makeTmpDir();
    const out = await setupCommand(["hooks"], {
      env: { JCODE_HOME: jcodeHome },
      command: "tasks-axi",
    });

    expect(installMock).toHaveBeenCalledWith({
      onError: expect.any(Function),
    });
    expect(out).toContain("status: installed");
    expect(out).toContain(
      "integrations: Claude Code, Codex, OpenCode, Jcode",
    );
    expect(() => decode(out)).not.toThrow();
    expect(readFileSync(join(jcodeHome, "config.toml"), "utf8")).toBe(
      '[hooks]\nsession_start = "tasks-axi"\n',
    );
  });

  it("preserves existing Jcode config and stays idempotent across reruns", async () => {
    const jcodeHome = makeTmpDir();
    const configPath = join(jcodeHome, "config.toml");
    writeFileSync(
      configPath,
      [
        "[cloud]",
        "local_access_seconds = 86400",
        "",
        "[hooks]",
        'session_start = "~/bin/jcode-event-log"',
        'turn_end = "~/bin/jcode-turn-notify"',
        "",
      ].join("\n"),
      "utf8",
    );

    const first = await setupCommand(["hooks"], {
      env: { JCODE_HOME: jcodeHome },
      command: "tasks-axi",
    });
    const afterFirst = readFileSync(configPath, "utf8");
    expect(first).toContain("status: installed");
    expect(afterFirst).toBe(
      [
        "[cloud]",
        "local_access_seconds = 86400",
        "",
        "[hooks]",
        'session_start = ["~/bin/jcode-event-log", "tasks-axi"]',
        'turn_end = "~/bin/jcode-turn-notify"',
        "",
      ].join("\n"),
    );

    const second = await setupCommand(["hooks"], {
      env: { JCODE_HOME: jcodeHome },
      command: "tasks-axi",
    });
    expect(second).toContain("status: installed");
    expect(readFileSync(configPath, "utf8")).toBe(afterFirst);
  });

  it("reports hook install failures from both axi-sdk-js and Jcode", async () => {
    const jcodeHome = makeTmpDir();
    const jcodeConfigPath = join(jcodeHome, "config.toml");
    mkdirSync(jcodeConfigPath, { recursive: true });

    installMock.mockImplementation((options) => {
      options?.onError?.("/tmp/settings.json: denied");
      options?.onError?.("/tmp/config.toml: denied");
    });

    const out = await setupCommand(["hooks"], {
      env: { JCODE_HOME: jcodeHome },
      command: "tasks-axi",
    });

    expect(out).toContain("status: partial");
    expect(out).toContain(
      "integrations: Claude Code, Codex, OpenCode, Jcode",
    );
    expect(out).toContain("failures[3]{message}:");
    expect(out).toContain("/tmp/settings.json: denied");
    expect(out).toContain("/tmp/config.toml: denied");
    expect(out).toContain(jcodeConfigPath);
    expect(out).not.toContain("status: installed");
  });

  it("rejects unknown setup actions", async () => {
    await expect(setupCommand(["unknown"])).rejects.toThrow(
      "Unknown setup action",
    );
  });
});
