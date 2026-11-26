import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import {
  extractNpmShimScriptPath,
  resolvePortableHookCommand,
  shouldInstallHooksForNodeAxiExecPath,
  type PortableHookCommandContext,
} from "axi-sdk-js";

export const DEFAULT_JCODE_HOOK_MARKER = "tasks-axi";

export interface JcodeConfigPathOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}

export interface ResolveJcodeHookCommandOptions {
  execPath: string;
  marker?: string;
  binaryNames?: string[];
  env?: NodeJS.ProcessEnv;
}

export interface InstallJcodeSessionStartHookOptions {
  marker?: string;
  execPath?: string;
  binaryNames?: string[];
  distEntrypoints?: string[];
  command?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  shouldInstall?: (execPath: string) => boolean;
  onError?: (message: string) => void;
}

export function resolveJcodeConfigPath(
  options: JcodeConfigPathOptions = {},
): string {
  const env = options.env ?? process.env;
  const jcodeHome = env.JCODE_HOME?.trim();
  if (jcodeHome) {
    return join(resolve(jcodeHome), "config.toml");
  }
  const home = options.homeDir ?? homedir();
  return join(home, ".jcode", "config.toml");
}

/**
 * Jcode parses hook commands shell-style (quotes and backslash escapes work)
 * and executes the first token directly without a shell. Quote paths containing
 * whitespace, quotes, or backslashes so the executable stays one token.
 */
export function formatJcodeHookCommand(command: string): string {
  if (!/[\s"'\\]/.test(command)) {
    return command;
  }
  const escaped = command.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

function buildPortableCommandContext(
  env: NodeJS.ProcessEnv = process.env,
): PortableHookCommandContext {
  const rawPath = env.PATH ?? env.Path ?? "";
  const pathEntries = rawPath.split(delimiter).filter(Boolean);
  const pathExtensions =
    process.platform === "win32"
      ? ["", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";")]
      : [""];
  return {
    pathEntries,
    pathExtensions,
    resolveRealPath: (absolutePath) => {
      try {
        const stat = statSync(absolutePath);
        if (!stat.isFile()) return undefined;
        return realpathSync(absolutePath);
      } catch {
        return undefined;
      }
    },
    resolveShimTarget: (shimPath) => {
      try {
        const relative = extractNpmShimScriptPath(
          readFileSync(shimPath, "utf-8"),
        );
        if (!relative) return undefined;
        return realpathSync(resolve(dirname(shimPath), relative));
      } catch {
        return undefined;
      }
    },
  };
}

export function resolveJcodeHookCommand(
  options: ResolveJcodeHookCommandOptions,
): string {
  const marker = options.marker ?? DEFAULT_JCODE_HOOK_MARKER;
  const binaryNames = options.binaryNames ?? [marker];
  const portable = resolvePortableHookCommand(
    options.execPath,
    binaryNames,
    marker,
    buildPortableCommandContext(options.env),
  );
  return formatJcodeHookCommand(portable);
}

function formatTomlBasicString(value: string): string {
  return JSON.stringify(value);
}

function splitShellWords(input: string): string[] | undefined {
  const words: string[] = [];
  let current = "";
  let inToken = false;
  let quote: '"' | "'" | undefined;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote === "'") {
      if (ch === "'") {
        quote = undefined;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = undefined;
      } else if (ch === "\\" && i + 1 < input.length) {
        const next = input[i + 1];
        if (next === '"' || next === "\\") {
          current += next;
          i++;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        words.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    inToken = true;
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "\\" && i + 1 < input.length) {
      current += input[i + 1];
      i++;
    } else {
      current += ch;
    }
  }

  if (quote !== undefined) {
    return undefined;
  }
  if (inToken) {
    words.push(current);
  }
  return words;
}

function isManagedJcodeHook(
  entry: string,
  targetCommand: string,
  marker: string,
): boolean {
  const trimmed = entry.trim();
  if (trimmed === targetCommand) {
    return true;
  }
  const words = splitShellWords(trimmed);
  if (!words || words.length !== 1) {
    return false;
  }
  const normalized = words[0].replaceAll("\\", "/").toLowerCase();
  const lowerMarker = marker.toLowerCase();
  const base = basename(normalized);
  if (
    base === lowerMarker ||
    base === `${lowerMarker}.cmd` ||
    base === `${lowerMarker}.exe`
  ) {
    return true;
  }
  const distSuffix = `dist/bin/${lowerMarker}.js`;
  return normalized === distSuffix || normalized.endsWith(`/${distSuffix}`);
}

interface ParsedTomlString {
  value: string;
  nextIndex: number;
}

function parseTomlBasicStringAt(
  src: string,
  start: number,
): ParsedTomlString {
  let out = "";
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      return { value: out, nextIndex: i + 1 };
    }
    if (ch === "\n" || ch === "\r") {
      throw new Error("unterminated basic string in [hooks].session_start");
    }
    if (ch === "\\") {
      if (i + 1 >= src.length) {
        throw new Error("unterminated escape sequence in [hooks].session_start");
      }
      const esc = src[i + 1];
      switch (esc) {
        case "b":
          out += "\b";
          i += 2;
          break;
        case "t":
          out += "\t";
          i += 2;
          break;
        case "n":
          out += "\n";
          i += 2;
          break;
        case "f":
          out += "\f";
          i += 2;
          break;
        case "r":
          out += "\r";
          i += 2;
          break;
        case '"':
          out += '"';
          i += 2;
          break;
        case "\\":
          out += "\\";
          i += 2;
          break;
        case "u": {
          const hex = src.slice(i + 2, i + 6);
          if (!/^[0-9A-Fa-f]{4}$/.test(hex)) {
            throw new Error(
              "invalid \\u escape sequence in [hooks].session_start",
            );
          }
          out += String.fromCodePoint(parseInt(hex, 16));
          i += 6;
          break;
        }
        case "U": {
          const hex = src.slice(i + 2, i + 10);
          if (!/^[0-9A-Fa-f]{8}$/.test(hex)) {
            throw new Error(
              "invalid \\U escape sequence in [hooks].session_start",
            );
          }
          const codePoint = parseInt(hex, 16);
          if (codePoint > 0x10ffff) {
            throw new Error(
              "invalid Unicode code point in [hooks].session_start",
            );
          }
          out += String.fromCodePoint(codePoint);
          i += 10;
          break;
        }
        default:
          throw new Error(
            `invalid escape \\${esc} in [hooks].session_start`,
          );
      }
      continue;
    }
    out += ch;
    i++;
  }
  throw new Error("unterminated basic string in [hooks].session_start");
}

function parseTomlLiteralStringAt(
  src: string,
  start: number,
): ParsedTomlString {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'") {
      return { value: src.slice(start + 1, i), nextIndex: i + 1 };
    }
    if (ch === "\n" || ch === "\r") {
      throw new Error("unterminated literal string in [hooks].session_start");
    }
    i++;
  }
  throw new Error("unterminated literal string in [hooks].session_start");
}

function parseTomlStringAt(src: string, start: number): ParsedTomlString {
  if (src.startsWith('"""', start) || src.startsWith("'''", start)) {
    throw new Error(
      "multiline strings are not supported in [hooks].session_start",
    );
  }
  if (src[start] === '"') {
    return parseTomlBasicStringAt(src, start);
  }
  if (src[start] === "'") {
    return parseTomlLiteralStringAt(src, start);
  }
  throw new Error(
    "expected a TOML string in [hooks].session_start",
  );
}

function parseTrailingComment(rest: string): string {
  const trimmed = rest.trimStart();
  if (trimmed === "") {
    return "";
  }
  if (trimmed.startsWith("#")) {
    return ` ${trimmed.trimEnd()}`;
  }
  throw new Error(
    `unexpected trailing content in [hooks].session_start: ${trimmed}`,
  );
}

type ParsedSessionStart =
  | { kind: "string"; value: string; trailingComment: string; endLine: number }
  | {
      kind: "array";
      values: string[];
      trailingComment: string;
      endLine: number;
    };

function parseSessionStartValue(
  lines: string[],
  startLine: number,
  initialRhs: string,
): ParsedSessionStart {
  const trimmed = initialRhs.trimStart();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const parsed = parseTomlStringAt(trimmed, 0);
    const trailingComment = parseTrailingComment(
      trimmed.slice(parsed.nextIndex),
    );
    return {
      kind: "string",
      value: parsed.value,
      trailingComment,
      endLine: startLine,
    };
  }

  if (!trimmed.startsWith("[")) {
    throw new Error(
      "unsupported [hooks].session_start value: expected a string or array of strings",
    );
  }

  // Scan across lines until the matching closing `]` is found outside strings and comments.
  let combined = trimmed;
  let endLine = startLine;
  let closeOffset = findArrayCloseOffset(combined);
  while (closeOffset === -1 && endLine + 1 < lines.length) {
    endLine++;
    combined += `\n${lines[endLine]}`;
    closeOffset = findArrayCloseOffset(combined);
  }
  if (closeOffset === -1) {
    throw new Error("unterminated array in [hooks].session_start");
  }

  const arrayBody = combined.slice(1, closeOffset);
  const trailingComment = parseTrailingComment(combined.slice(closeOffset + 1));
  const values = parseTomlStringArrayBody(arrayBody);

  return {
    kind: "array",
    values,
    trailingComment,
    endLine,
  };
}

function findArrayCloseOffset(src: string): number {
  let depth = 0;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "#") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (ch === '"') {
      const parsed = parseTomlBasicStringAt(src, i);
      i = parsed.nextIndex;
      continue;
    }
    if (ch === "'") {
      const parsed = parseTomlLiteralStringAt(src, i);
      i = parsed.nextIndex;
      continue;
    }
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

function parseTomlStringArrayBody(body: string): string[] {
  const values: string[] = [];
  let i = 0;

  const skipWsAndComments = () => {
    while (i < body.length) {
      const ch = body[i];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        i++;
        continue;
      }
      if (ch === "#") {
        while (i < body.length && body[i] !== "\n") i++;
        continue;
      }
      break;
    }
  };

  skipWsAndComments();
  while (i < body.length) {
    const parsed = parseTomlStringAt(body, i);
    values.push(parsed.value);
    i = parsed.nextIndex;
    skipWsAndComments();
    if (i >= body.length) {
      break;
    }
    if (body[i] !== ",") {
      throw new Error(
        "expected ',' between elements in [hooks].session_start array",
      );
    }
    i++;
    skipWsAndComments();
  }

  return values;
}

/**
 * Track whether a line leaves us inside a TOML triple-quoted multiline string
 * so table headers and keys inside multiline strings are never misread.
 */
function advanceMultilineStringState(
  line: string,
  state: '"""' | "'''" | undefined,
): '"""' | "'''" | undefined {
  let current = state;
  let i = 0;
  while (i < line.length) {
    if (current !== undefined) {
      if (current === '"""' && line[i] === "\\" && i + 1 < line.length) {
        i += 2;
        continue;
      }
      if (line.startsWith(current, i)) {
        current = undefined;
        i += 3;
        continue;
      }
      i++;
      continue;
    }

    const ch = line[i];
    if (ch === "#") {
      break;
    }
    if (line.startsWith('"""', i)) {
      current = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      current = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < line.length) {
        if (line[i] === "\\" && i + 1 < line.length) {
          i += 2;
          continue;
        }
        if (line[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "'") {
      i++;
      while (i < line.length && line[i] !== "'") {
        i++;
      }
      if (i < line.length) i++;
      continue;
    }
    i++;
  }
  return current;
}

function parseTableHeader(line: string): string | undefined {
  const match = line.match(/^\s*(\[{1,2})([^\]]+)(\]{1,2})\s*(?:#.*)?$/);
  if (!match) return undefined;
  const isValidBrackets =
    (match[1] === "[" && match[3] === "]") ||
    (match[1] === "[[" && match[3] === "]]");
  if (!isValidBrackets) return undefined;
  return match[2].trim();
}

export function computeJcodeConfigUpdate(
  content: string,
  command: string,
  marker: string = DEFAULT_JCODE_HOOK_MARKER,
): [string, boolean] {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const targetCommand = command;

  if (content.trim().length === 0) {
    return [
      `[hooks]${newline}session_start = ${formatTomlBasicString(targetCommand)}${newline}`,
      true,
    ];
  }

  const lines = content.split(/\r?\n/);
  let multilineState: '"""' | "'''" | undefined;
  let currentSection: string | undefined;
  let hooksHeaderIndex: number | undefined;
  let hooksSectionEndIndex: number | undefined;

  let found:
    | {
        startLine: number;
        indent: string;
        keyName: string;
        rhs: string;
      }
    | undefined;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (multilineState !== undefined) {
      multilineState = advanceMultilineStringState(line, multilineState);
      continue;
    }

    const tableName = parseTableHeader(line);
    if (tableName !== undefined) {
      if (currentSection === "hooks" && hooksSectionEndIndex === undefined) {
        hooksSectionEndIndex = index;
      }
      currentSection = tableName;
      if (tableName === "hooks" && hooksHeaderIndex === undefined) {
        hooksHeaderIndex = index;
      }
      continue;
    }

    if (currentSection === "hooks") {
      const match = line.match(/^(\s*)(session_start)\s*=\s*(.*)$/);
      if (match && !found) {
        found = {
          startLine: index,
          indent: match[1],
          keyName: match[2],
          rhs: match[3],
        };
        break;
      }
    } else if (currentSection === undefined) {
      const match = line.match(/^(\s*)(hooks\.session_start)\s*=\s*(.*)$/);
      if (match && !found) {
        found = {
          startLine: index,
          indent: match[1],
          keyName: match[2],
          rhs: match[3],
        };
        break;
      }
    }

    multilineState = advanceMultilineStringState(line, multilineState);
  }

  if (found) {
    const parsed = parseSessionStartValue(lines, found.startLine, found.rhs);
    let renderedValue: string;

    if (parsed.kind === "string") {
      const existing = parsed.value;
      if (existing.trim() === "") {
        renderedValue = formatTomlBasicString(targetCommand);
      } else if (isManagedJcodeHook(existing, targetCommand, marker)) {
        if (existing === targetCommand) {
          return [content, false];
        }
        renderedValue = formatTomlBasicString(targetCommand);
      } else {
        renderedValue = `[${formatTomlBasicString(existing)}, ${formatTomlBasicString(targetCommand)}]`;
      }
    } else {
      const managedIndices: number[] = [];
      for (let i = 0; i < parsed.values.length; i++) {
        if (isManagedJcodeHook(parsed.values[i], targetCommand, marker)) {
          managedIndices.push(i);
        }
      }

      if (
        managedIndices.length === 1 &&
        parsed.values[managedIndices[0]] === targetCommand
      ) {
        return [content, false];
      }

      let nextValues: string[];
      if (managedIndices.length > 0) {
        const firstManaged = managedIndices[0];
        const managedSet = new Set(managedIndices);
        nextValues = [];
        for (let i = 0; i < parsed.values.length; i++) {
          if (i === firstManaged) {
            nextValues.push(targetCommand);
          } else if (!managedSet.has(i)) {
            nextValues.push(parsed.values[i]);
          }
        }
      } else {
        nextValues = [...parsed.values, targetCommand];
      }

      renderedValue = `[${nextValues.map(formatTomlBasicString).join(", ")}]`;
    }

    const updatedLines = [...lines];
    const replacement = `${found.indent}${found.keyName} = ${renderedValue}${parsed.trailingComment}`;
    updatedLines.splice(
      found.startLine,
      parsed.endLine - found.startLine + 1,
      replacement,
    );
    return [updatedLines.join(newline), true];
  }

  if (hooksHeaderIndex !== undefined) {
    const sectionEnd = hooksSectionEndIndex ?? lines.length;
    let insertAt = sectionEnd;
    while (insertAt > hooksHeaderIndex + 1 && lines[insertAt - 1].trim() === "") {
      insertAt--;
    }
    const updatedLines = [...lines];
    updatedLines.splice(
      insertAt,
      0,
      `session_start = ${formatTomlBasicString(targetCommand)}`,
    );
    const joined = updatedLines.join(newline);
    return [joined.endsWith(newline) ? joined : `${joined}${newline}`, true];
  }

  const separator = content.endsWith(newline)
    ? content.endsWith(`${newline}${newline}`)
      ? ""
      : newline
    : `${newline}${newline}`;
  return [
    `${content}${separator}[hooks]${newline}session_start = ${formatTomlBasicString(targetCommand)}${newline}`,
    true,
  ];
}

export function installJcodeSessionStartHook(
  options: InstallJcodeSessionStartHookOptions = {},
): void {
  const marker = options.marker ?? DEFAULT_JCODE_HOOK_MARKER;
  let command: string;

  if (options.command !== undefined) {
    command = options.command;
  } else {
    const rawExecPath = options.execPath ?? process.argv[1];
    if (!rawExecPath) {
      return;
    }
    const execPath = resolve(rawExecPath);
    const binaryNames = options.binaryNames ?? [marker];
    const distEntrypoints = options.distEntrypoints ?? [
      `dist/bin/${marker}.js`,
    ];
    const shouldInstall =
      options.shouldInstall ??
      ((candidatePath: string) =>
        shouldInstallHooksForNodeAxiExecPath(candidatePath, {
          marker,
          binaryNames,
          distEntrypoints,
        }));
    if (!shouldInstall(execPath)) {
      return;
    }
    command = resolveJcodeHookCommand({
      execPath,
      marker,
      binaryNames,
      env: options.env,
    });
  }

  const configPath = resolveJcodeConfigPath({
    homeDir: options.homeDir,
    env: options.env,
  });

  try {
    mkdirSync(dirname(configPath), { recursive: true });
    const current = existsSync(configPath)
      ? readFileSync(configPath, "utf-8")
      : "";
    const [updated, changed] = computeJcodeConfigUpdate(
      current,
      command,
      marker,
    );
    if (changed) {
      writeFileSync(configPath, updated, "utf-8");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    options.onError?.(`${configPath}: ${message}`);
  }
}
