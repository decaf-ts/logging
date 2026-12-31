import {
  DefaultRedactionKeys,
  DefaultRedactionPatterns,
  DefaultRedactionReplacement,
} from "../constants";
import { LoggingConfig, LoggingFilter, LogMeta } from "../types";

const MAX_REDACTION_DEPTH = 1000;
const UNSAFE_META_KEYS = new Set(["__proto__", "toJSON"]);

const normalizeKey = (key: string): string =>
  key.toLowerCase().replace(/[^a-z0-9]/g, "");

const matchesSensitiveKey = (
  normalized: string,
  sensitiveKeys: Set<string>
): boolean => {
  if (sensitiveKeys.has(normalized)) return true;
  for (const key of sensitiveKeys) {
    if (key.length < 4) continue;
    if (normalized.endsWith(key) || normalized.startsWith(key)) return true;
  }
  return false;
};

const isOpaqueObject = (value: object): boolean =>
  value instanceof Date ||
  value instanceof Error ||
  value instanceof RegExp ||
  value instanceof ArrayBuffer ||
  ArrayBuffer.isView(value) ||
  value instanceof Map ||
  value instanceof Set;

const isEnabled = (config: LoggingConfig): boolean =>
  config.redaction?.enabled !== false;

const resolveReplacement = (config: LoggingConfig): string =>
  typeof config.redaction?.replacement === "string"
    ? config.redaction.replacement
    : DefaultRedactionReplacement;

const resolveKeys = (config: LoggingConfig): Set<string> => {
  const configured = config.redaction?.keys;
  const keys = Array.isArray(configured) ? configured : DefaultRedactionKeys;
  const normalized = new Set<string>();
  keys.forEach((key) => {
    if (typeof key !== "string") return;
    const value = normalizeKey(key);
    if (value) normalized.add(value);
  });
  return normalized;
};

const compilePatterns = (config: LoggingConfig): RegExp[] => {
  const configured = config.redaction?.patterns;
  const sources = Array.isArray(configured)
    ? configured
    : DefaultRedactionPatterns;
  const patterns: RegExp[] = [];
  sources.forEach((source) => {
    if (typeof source !== "string" || !source.length) return;
    try {
      patterns.push(new RegExp(source, "gi"));
    } catch {
      return;
    }
  });
  return patterns;
};

const redactString = (
  value: string,
  patterns: RegExp[],
  replacement: string
): string => {
  let current = value;
  patterns.forEach((pattern) => {
    pattern.lastIndex = 0;
    current = current.replace(pattern, () => replacement);
  });
  return current;
};

const safeKeys = (value: object): string[] => {
  try {
    return Object.keys(value);
  } catch {
    return [];
  }
};

const defineOwn = (
  target: Record<string, unknown> | unknown[],
  key: string,
  value: unknown
): void => {
  try {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } catch {
    return;
  }
};

type CloneFrame = {
  source: Record<string, unknown> | unknown[];
  target: Record<string, unknown> | unknown[];
  depth: number;
  keys: string[];
  index: number;
};

const serializeOpaque = (
  value: object,
  patterns: RegExp[],
  replacement: string,
  unreadable: string
): unknown => {
  try {
    if (value instanceof Date) {
      const time = value.getTime();
      return redactString(
        Number.isNaN(time) ? String(value) : value.toISOString(),
        patterns,
        replacement
      );
    }
    if (value instanceof RegExp) {
      return redactString(value.toString(), patterns, replacement);
    }
    if (value instanceof Error) {
      const safe: Record<string, unknown> = {};
      defineOwn(
        safe,
        "name",
        redactString(String(value.name || "Error"), patterns, replacement)
      );
      defineOwn(
        safe,
        "message",
        redactString(String(value.message ?? ""), patterns, replacement)
      );
      if (typeof value.stack === "string") {
        defineOwn(
          safe,
          "stack",
          redactString(value.stack, patterns, replacement)
        );
      }
      const code = (value as { code?: unknown }).code;
      if (code !== undefined) {
        defineOwn(
          safe,
          "code",
          typeof code === "bigint"
            ? redactString(code.toString(), patterns, replacement)
            : typeof code === "string"
              ? redactString(code, patterns, replacement)
              : code
        );
      }
      return safe;
    }
    if (value instanceof ArrayBuffer) return `[ArrayBuffer ${value.byteLength}]`;
    if (ArrayBuffer.isView(value)) {
      return `[ArrayBufferView ${value.byteLength}]`;
    }
    if (value instanceof Map) return `[Map size=${value.size}]`;
    if (value instanceof Set) return `[Set size=${value.size}]`;
    return unreadable;
  } catch {
    return unreadable;
  }
};

const cloneAndRedact = (
  meta: LogMeta,
  sensitiveKeys: Set<string>,
  patterns: RegExp[],
  replacement: string,
  unreadable: string
): LogMeta => {
  let rootIsArray: boolean;
  try {
    rootIsArray = Array.isArray(meta);
  } catch {
    return { unreadable } as LogMeta;
  }
  const root = (rootIsArray ? [] : {}) as LogMeta;
  const clones = new WeakMap<object, unknown>();
  const active = new Set<object>();
  try {
    clones.set(meta as object, root);
  } catch {
    return { unreadable } as LogMeta;
  }
  active.add(meta as object);
  const sourceMeta = meta as Record<string, unknown> | unknown[];
  const stack: CloneFrame[] = [
    {
      source: sourceMeta,
      target: root as Record<string, unknown> | unknown[],
      depth: 0,
      keys: safeKeys(meta as object),
      index: 0,
    },
  ];

  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.keys.length) {
      active.delete(frame.source as object);
      stack.pop();
      continue;
    }
    const key = frame.keys[frame.index++];
    const isArray = Array.isArray(frame.source);
    const target = frame.target;
    if (!isArray && UNSAFE_META_KEYS.has(key)) continue;
    if (
      !isArray &&
      matchesSensitiveKey(normalizeKey(key), sensitiveKeys)
    ) {
      defineOwn(target, key, replacement);
      continue;
    }
    let value: unknown;
    try {
      value = (frame.source as Record<string, unknown>)[key];
    } catch {
      defineOwn(target, key, unreadable);
      continue;
    }
    if (typeof value === "function" || typeof value === "symbol") continue;
    if (value === null || typeof value !== "object") {
      defineOwn(
        target,
        key,
        typeof value === "bigint"
          ? redactString(value.toString(), patterns, replacement)
          : typeof value === "string"
            ? redactString(value, patterns, replacement)
            : value
      );
      continue;
    }
    let opaque: boolean;
    try {
      opaque = isOpaqueObject(value);
    } catch {
      defineOwn(target, key, unreadable);
      continue;
    }
    if (opaque) {
      defineOwn(
        target,
        key,
        serializeOpaque(value, patterns, replacement, unreadable)
      );
      continue;
    }
    if (active.has(value)) {
      defineOwn(target, key, "[Circular]");
      continue;
    }
    if (frame.depth + 1 >= MAX_REDACTION_DEPTH) {
      defineOwn(target, key, "[MaxDepth]");
      continue;
    }
    const existing = clones.get(value);
    if (existing !== undefined) {
      defineOwn(target, key, existing);
      continue;
    }
    let clone: Record<string, unknown> | unknown[];
    try {
      clone = Array.isArray(value) ? [] : {};
    } catch {
      defineOwn(target, key, unreadable);
      continue;
    }
    clones.set(value, clone);
    active.add(value);
    defineOwn(target, key, clone);
    stack.push({
      source: value as Record<string, unknown> | unknown[],
      target: clone,
      depth: frame.depth + 1,
      keys: safeKeys(value),
      index: 0,
    });
  }

  return root;
};

/**
 * @description Defensively clones and normalizes structured metadata without redacting it.
 * @summary Creates a deep, iterative, caller-safe copy of a metadata bag before metadata filters run. Traversal uses safe own-property definition (`Object.defineProperty`) and strips the unsafe keys `__proto__` and `toJSON` from object nodes; repeated references become shared clones, ancestor cycles become `"[Circular]"`, and nesting deeper than 1000 levels becomes `"[MaxDepth]"`. Non-JSON values are normalized without mutating the input: `bigint` values become strings, functions and symbols are dropped, and opaque objects become safe placeholder representations (`Date` becomes an ISO/string value, `RegExp` its string form, `Error` a plain object with `name`/`message`/optional `stack`/`code`, `ArrayBuffer` `"[ArrayBuffer <bytes>]"`, buffer views `"[ArrayBufferView <bytes>]"`, and `Map`/`Set` `"[Map size=<n>]"`/`"[Set size=<n>]"`). Unreadable or proxy-backed fields are handled fail-closed: a throwing property getter yields `"[Unreadable]"` and a root object that cannot be inspected becomes `{ unreadable: "[Unreadable]" }`. It applies no key or pattern redaction; callers such as {@link RedactingFilter.filterMeta} compose redaction on top of this clone, and the input is never mutated.
 * @param {LogMeta} meta - The metadata object to clone and sanitize.
 * @returns {LogMeta} A cloned, normalized metadata object; non-object input is returned unchanged, and an unexpected failure returns a fail-closed `{ unreadable: "[Unreadable]" }` object.
 * @function sanitizeMeta
 * @example
 * const safe = sanitizeMeta({ userId: "u1" });
 * safe.userId === "u1"; // true, and `safe` is a new object
 * @mermaid
 * %%{init: {'theme':'base','themeVariables':{'primaryColor':'#E8F0FE','primaryTextColor':'#1A1A1A','primaryBorderColor':'#7A9CC6','lineColor':'#5B7C99','actorBkg':'#E8F0FE','actorBorder':'#7A9CC6','actorTextColor':'#1A1A1A','signalColor':'#4A6B8A','signalTextColor':'#1A1A1A','activationBkgColor':'#D6E4F5','activationBorderColor':'#7A9CC6'}}}%%
 * sequenceDiagram
 *   autonumber
 *   participant L as MiniLogger
 *   participant S as sanitizeMeta
 *   participant M as Metadata graph
 *   L->>S: sanitizeMeta(meta)
 *   activate S
 *   alt meta is not an object
 *     S-->>L: meta unchanged
 *   else object
 *     S->>M: walk properties iteratively
 *     activate M
 *     M-->>S: primitives, normalized opaque values, shared clones, "[Circular]", "[MaxDepth]", "[Unreadable]"
 *     deactivate M
 *     S-->>L: cloned metadata
 *   end
 *   deactivate S
 * @memberOf module:Logging
 */
export const sanitizeMeta = (meta: LogMeta): LogMeta => {
  if (!meta || typeof meta !== "object") return meta;
  try {
    return cloneAndRedact(meta, new Set<string>(), [], "", "[Unreadable]");
  } catch {
    return { unreadable: "[Unreadable]" } as LogMeta;
  }
};

/**
 * @description The built-in filter that redacts sensitive messages and structured metadata.
 * @summary Installed by default by {@link MiniLogger} when `LoggingConfig.filters` is omitted and `LoggingConfig.redaction.enabled` is not `false`. In message mode it replaces configured string patterns (default {@link DefaultRedactionPatterns}) with the configured replacement (default {@link DefaultRedactionReplacement}); in metadata mode it deep-clones the metadata through the same iterative clone as {@link sanitizeMeta} (stripping `__proto__`/`toJSON` and normalizing non-JSON/opaque values) and additionally replaces any field whose normalized name matches a configured key (default {@link DefaultRedactionKeys}) on equality or, for keys with a normalized length of at least four, on prefix/suffix variants, and masks matching substrings inside nested string values. It is deterministic and non-mutating, never throws into the logging pipeline, skips invalid patterns, handles unreadable/proxy fields fail-closed, and honors `redaction.enabled: false` by returning its inputs unchanged.
 * @class RedactingFilter
 * @example
 * import { DefaultLoggingConfig, Logging, RedactingFilter } from "@decaf-ts/logging";
 *
 * const filter = new RedactingFilter();
 * const config = {
 *   ...DefaultLoggingConfig,
 *   redaction: { enabled: true, replacement: "[REDACTED]" },
 * };
 *
 * filter.filter(config, "authorization: Bearer abc123", []);
 * // => "authorization: [REDACTED]"
 *
 * filter.filterMeta(config, { password: "hunter2", userId: "u1" }, []);
 * // => { password: "[REDACTED]", userId: "u1" }
 * @mermaid
 * %%{init: {'theme':'base','themeVariables':{'primaryColor':'#E8F0FE','primaryTextColor':'#1A1A1A','primaryBorderColor':'#7A9CC6','lineColor':'#5B7C99','actorBkg':'#E8F0FE','actorBorder':'#7A9CC6','actorTextColor':'#1A1A1A','signalColor':'#4A6B8A','signalTextColor':'#1A1A1A','activationBkgColor':'#D6E4F5','activationBorderColor':'#7A9CC6'}}}%%
 * sequenceDiagram
 *   autonumber
 *   participant L as MiniLogger
 *   participant R as RedactingFilter
 *   L->>R: filter(config, message, context)
 *   activate R
 *   alt redaction disabled
 *     R-->>L: message unchanged
 *   else enabled
 *     R->>R: apply configured/default patterns
 *     R-->>L: redacted message
 *   end
 *   deactivate R
 *   L->>R: filterMeta(config, meta, context)
 *   activate R
 *   alt disabled or meta not an object
 *     R-->>L: meta unchanged
 *   else enabled
 *     R->>R: clone metadata, replace sensitive keys and string matches
 *     R-->>L: redacted metadata clone
 *   end
 *   deactivate R
 */
export class RedactingFilter implements LoggingFilter {
  /**
   * @description Redacts sensitive substrings from a log message.
   * @summary When `redaction.enabled` is not `false`, applies every configured or default regular-expression pattern (compiled case-insensitively and globally) to the message and replaces each match with the configured or default replacement text. Invalid pattern sources are skipped. The input string is not mutated.
   * @param {LoggingConfig} config - Active logging configuration providing the `redaction` settings.
   * @param {string} message - The message to redact.
   * @param {string[]} context - Context identifiers associated with the message (unused by this filter).
   * @returns {string} The redacted message, or the original message when redaction is disabled or no pattern matches.
   */
  filter(
    config: LoggingConfig,
    message: string,
    context: string[]
  ): string {
    void context;
    if (!isEnabled(config)) return message;
    return redactString(
      message,
      compilePatterns(config),
      resolveReplacement(config)
    );
  }

  /**
   * @description Redacts sensitive fields and string values from structured metadata.
   * @summary When `redaction.enabled` is not `false` and `meta` is an object, deep-clones the metadata through the same iterative clone used by {@link sanitizeMeta} — stripping `__proto__`/`toJSON`, dropping functions and symbols, converting BigInt to strings, and normalizing opaque objects (`Date`, `RegExp`, `Error`, `Map`, `Set`, `ArrayBuffer`, buffer views) to safe string/object/placeholder representations — and replaces values whose normalized field name matches a configured key (default {@link DefaultRedactionKeys}; equality, plus prefix/suffix matching for keys with a normalized length of at least four) as well as matching substrings inside nested string values. Cycles become `"[Circular]"`, nesting deeper than 1000 levels becomes `"[MaxDepth]"`, invalid regexes are skipped, and the caller's input is never mutated. Non-object input or disabled redaction returns the original `meta`; unreadable/proxy failures are handled fail-closed (a failing field becomes the configured replacement or `"[Unreadable]"` when the replacement is empty, and an unexpected failure returns `{ unreadable: replacement }`).
   * @param {LoggingConfig} config - Active logging configuration providing the `redaction` settings.
   * @param {LogMeta} meta - The structured metadata to redact.
   * @param {string[]} context - Context identifiers associated with the message (unused by this filter).
   * @returns {LogMeta} A new redacted metadata object, or the original `meta` when redaction does not apply.
   */
  filterMeta(
    config: LoggingConfig,
    meta: LogMeta,
    context: string[]
  ): LogMeta {
    void context;
    if (!meta || typeof meta !== "object") return meta;
    if (!isEnabled(config)) return meta;
    const replacement = resolveReplacement(config);
    try {
      return cloneAndRedact(
        meta,
        resolveKeys(config),
        compilePatterns(config),
        replacement,
        replacement || "[Unreadable]"
      );
    } catch {
      return { unreadable: replacement || "[Unreadable]" } as LogMeta;
    }
  }
}
