import { AxiError, installSessionStartHooks } from "axi-sdk-js";
import { installJcodeSessionStartHook } from "../jcode-hooks.js";
import { field, renderHelp, renderList, renderOutput } from "../toon.js";

export interface SetupCommandOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  command?: string;
  shouldInstall?: (execPath: string) => boolean;
}

export const SETUP_HELP = `usage: tasks-axi setup hooks
Install or repair agent SessionStart hooks so the backlog is injected as ambient
context at session start for Claude Code, Codex, OpenCode, and Jcode.

examples:
  tasks-axi setup hooks
`;

export async function setupCommand(
  args: string[],
  options: SetupCommandOptions = {},
): Promise<string> {
  if (args.length !== 1 || args[0] !== "hooks") {
    throw new AxiError("Unknown setup action", "VALIDATION_ERROR", [
      "Run `tasks-axi setup hooks`",
    ]);
  }

  const failures: string[] = [];
  const onError = (message: string) => failures.push(message);
  installSessionStartHooks({
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    ...(options.execPath !== undefined ? { execPath: options.execPath } : {}),
    ...(options.shouldInstall !== undefined
      ? { shouldInstall: options.shouldInstall }
      : {}),
    onError,
  });
  installJcodeSessionStartHook({
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.execPath !== undefined ? { execPath: options.execPath } : {}),
    ...(options.command !== undefined ? { command: options.command } : {}),
    ...(options.shouldInstall !== undefined
      ? { shouldInstall: options.shouldInstall }
      : {}),
    onError,
  });

  if (failures.length > 0) {
    return renderOutput([
      "hooks:\n  status: partial\n  integrations: Claude Code, Codex, OpenCode, Jcode",
      renderList(
        "failures",
        failures.map((message) => ({ message })),
        [field("message")],
      ),
      renderHelp(["Fix the listed files and rerun `tasks-axi setup hooks`"]),
    ]);
  }

  return renderOutput([
    "hooks:\n  status: installed\n  integrations: Claude Code, Codex, OpenCode, Jcode",
    renderHelp([
      "Restart your agent session to receive tasks-axi ambient context",
    ]),
  ]);
}
