import { ObjectAccumulator } from "typed-object-accumulator";
import { toENVFormat } from "./text";
import { isBrowser } from "./web";
import {
  BrowserEnvKey,
  DefaultLoggingConfig,
  ENV_PATH_DELIMITER,
} from "./constants";

/**
 * @description A factory type for creating Environment instances.
 * @summary This describes factories that construct {@link Environment} derivatives with custom initialization.
 * @template T - The type of object the Environment will accumulate.
 * @template E - The specific Environment type to be created, extending Environment<T>.
 * @typedef {function(unknown[]): E} EnvironmentFactory
 * @memberOf module:Logging
 */
export type EnvironmentFactory<T extends object, E extends Environment<T>> = (
  ...args: unknown[]
) => E;

type EnvironmentProperties<T extends object> = {
  [K in keyof T]: T[K];
};

// Default to `any` so standalone static `Environment.accumulate(...)` calls
// remain permissive and don't narrow the global singleton's shape.
export type EnvironmentInstance<T extends object = any> = Environment<T> &
  EnvironmentProperties<T> & { orThrow(): EnvironmentInstance<T> };

export type AccumulatedEnvironment<T extends object = any> =
  Omit<Environment<T>, "accumulate"> &
    EnvironmentProperties<T> & {
      orThrow(): EnvironmentInstance<T>;
      accumulate<V extends object>(value: V): AccumulatedEnvironment<T & V>;
    };

/**
 * @description An environment accumulator that lazily reads from runtime sources.
 * @summary This class extends {@link ObjectAccumulator} to merge configuration objects while resolving values from Node or browser environment variables on demand.
 * @template T
 * @class Environment
 * @example
 * const Config = Environment.accumulate({ logging: { level: "info" } });
 * console.log(Config.logging.level);
 * console.log(String(Config.logging.level)); // => LOGGING__LEVEL key when serialized
 * @mermaid
 * sequenceDiagram
 *   participant Client
 *   participant Env as Environment
 *   participant Process as process.env
 *   participant Browser as globalThis.ENV
 *   Client->>Env: accumulate(partialConfig)
 *   Env->>Env: expand(values)
 *   Client->>Env: Config.logging.level
 *   alt Browser runtime
 *     Env->>Browser: lookup ENV key
 *     Browser-->>Env: resolved value
 *   else Node runtime
 *     Env->>Process: lookup ENV key
 *     Process-->>Env: resolved value
 *   end
 *   Env-->>Client: merged value
 */
const EmptyValue = Symbol("EnvironmentEmpty");
const ModelSymbol = Symbol("EnvironmentModel");
/**
 * @description Hidden key under which expanded seed values are stored.
 * @summary Each {@link Environment} instance keeps a non-enumerable, writable record of the raw seed values passed to {@link Environment.expand}. Property getters read from this store (falling back to it after runtime environment lookups), setters write back into it, and {@link Environment.resolve} reads it to produce plain, proxy-free configuration values without enumerating or traversing the instance's proxied properties.
 * @type {symbol}
 */
const ValuesSymbol = Symbol("EnvironmentValues");

let environmentRevision = 0;

/**
 * @description Returns the current monotonic environment revision counter.
 * @summary The counter starts at zero and increments each time {@link Environment.expand} defines environment properties or a configured environment property is assigned through its setter. {@link Logging.getConfigVersion} combines this revision with its own configuration revision so cached logging configuration snapshots are invalidated after environment mutations.
 * @function getEnvironmentRevision
 * @return {number} The current environment revision token.
 * @memberOf module:Logging
 */
export const getEnvironmentRevision = (): number => environmentRevision;

const camelCasePattern = /^[a-z][a-zA-Z0-9]*$/;

export class Environment<T extends object> extends ObjectAccumulator<T> {
  /**
   * @static
   * @protected
   * @description A factory function for creating Environment instances.
   * @summary Defines how new instances of the Environment class should be created.
   * @return {Environment<any>} A new instance of the Environment class.
   */
  protected static factory: EnvironmentFactory<any, any> =
    (): Environment<any> => new Environment();

  /**
   * @static
   * @private
   * @description The singleton instance of the Environment class.
   * @type {Environment<any>}
   */
  private static _instance: Environment<any>;

  protected constructor() {
    super();
    Object.defineProperty(this, ModelSymbol, {
      value: {},
      writable: true,
      enumerable: false,
      configurable: false,
    });
    Object.defineProperty(this, ValuesSymbol, {
      value: {},
      writable: true,
      enumerable: false,
      configurable: false,
    });
  }

  private static isProxyableObject(value: unknown): value is object {
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return true;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  /**
   * @description Retrieves a value from the runtime environment.
   * @summary This method handles browser and Node.js environments by normalizing keys and parsing values.
   * @param {string} k - The key to resolve from the environment.
   * @return {unknown} The value that is resolved from the environment, or `undefined` if it is absent.
   */
  protected fromEnv(k: string) {
    let env: Record<string, unknown>;
    if (isBrowser()) {
      env =
        (
          globalThis as typeof globalThis & {
            [BrowserEnvKey]: Record<string, any>;
          }
        )[BrowserEnvKey] || {};
    } else {
      env = globalThis.process.env;
      k = toENVFormat(k);
    }
    return this.parseEnvValue(env[k]);
  }

  /**
   * @description Converts stringified environment values into native types.
   * @summary This method interprets booleans and numbers, while leaving other types unchanged.
   * @param {unknown} val - The raw value that is retrieved from the environment.
   * @return {unknown} The parsed value, converted to a boolean or number, or left as-is.
   */
  protected parseEnvValue(val: unknown) {
    return Environment.parseRuntimeValue(val);
  }

  private static parseRuntimeValue(val: unknown) {
    if (typeof val !== "string") return val;
    if (val === "true") return true;
    if (val === "false") return false;
    const trimmed = val.trim();
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      return Number(trimmed);
    }
    return val;
  }

  /**
   * @description Expands an object into the environment.
   * @summary This method defines lazy properties that first consult runtime variables before falling back to the raw seed values held in the hidden {@link ValuesSymbol} store. Seed values are also merged into the model metadata. Each property defined here increments the environment revision returned by {@link getEnvironmentRevision}, and each later assignment through the generated property setter updates the hidden store and increments the revision again, invalidating cached logging configuration snapshots.
   * @template V - The type of the object being expanded.
   * @param {V} value - The object to expose through environment getters and setters.
   * @return {void}
   */
  protected override expand<V extends object>(value: V): void {
    const values = (this as any)[ValuesSymbol] as Record<string, unknown>;
    Object.entries(value).forEach(([k, v]) => {
      environmentRevision++;
      Environment.mergeModel((this as any)[ModelSymbol], k, v);
      values[k] = v;
      Object.defineProperty(this, k, {
        get: () => {
          const fromEnv = this.fromEnv(k);
          if (typeof fromEnv !== "undefined") return fromEnv;
          const current = values[k];
          if (current && typeof current === "object") {
            if (Array.isArray(current))
              return Environment.buildEnvProxy(current as any, [k]);
            return Environment.buildEnvProxy(current as any, [k]);
          }
          // If the model provides an empty string, mark with EmptyValue so instance proxy can return undefined without enabling key composition
          if (current === "") {
            return EmptyValue as unknown as V[keyof V];
          }
          return current as V[keyof V];
        },
        set: (val: V[keyof V]) => {
          values[k] = val;
          environmentRevision++;
        },
        configurable: true,
        enumerable: true,
      });
    });
  }

  /**
   * @description Recursively resolves a seed value into a plain, proxy-free copy.
   * @summary Walks a seed value alongside its environment path so runtime environment overrides are applied at every depth. Empty-string seeds resolve to `undefined`; primitives and non-proxyable objects (objects with a prototype other than `Object.prototype` or `null`, such as class instances, dates, or functions) are returned unchanged; circular references are guarded with the `seen` set. Arrays are rebuilt from their indexed own values and only returned when non-empty. Plain objects are inspected through their own property descriptors without triggering getters, and a shallow copy is produced only when a descendant actually changed, preserving property attributes. Runtime reads are performed before descending into the seed value.
   * @private
   * @static
   * @param {unknown} value - The raw seed value to resolve.
   * @param {string[]} path - The path segments of `value` within the environment, used for runtime key lookup.
   * @param {WeakSet<object>} seen - The set of currently visited objects used to break cycles.
   * @return {unknown} The resolved plain value, or the original value when no runtime override or empty-string seed applies.
   */
  private static resolvePlain(
    value: unknown,
    path: string[],
    seen: WeakSet<object>
  ): unknown {
    const { value: runtimeRaw } = Environment.readRuntimeForPath(path);
    if (typeof runtimeRaw !== "undefined") {
      return Environment.parseRuntimeValue(runtimeRaw);
    }
    if (value === "") return undefined;
    if (!value || typeof value !== "object") return value;
    if (!Environment.isProxyableObject(value)) return value;
    if (seen.has(value)) return value;
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        const resolved: unknown[] = [];
        const source = value as unknown[];
        for (let index = 0; index < source.length; index++) {
          const descriptor = Object.getOwnPropertyDescriptor(source, index);
          const entry =
            descriptor && "value" in descriptor ? descriptor.value : undefined;
          resolved[index] = Environment.resolvePlain(
            entry,
            [...path, String(index)],
            seen
          );
        }
        return resolved.length ? resolved : value;
      }
      let changed = false;
      const source = value as Record<string, unknown>;
      const descriptors = Object.keys(source)
        .map((key) => [key, Object.getOwnPropertyDescriptor(source, key)] as const)
        .filter((entry): entry is readonly [string, PropertyDescriptor] =>
          Boolean(entry[1])
        );
      const resolvedValues = new Map<string, unknown>();
      descriptors.forEach(([childKey, descriptor]) => {
        if (!("value" in descriptor)) return;
        const next = Environment.resolvePlain(
          descriptor.value,
          [...path, childKey],
          seen
        );
        if (next !== descriptor.value) changed = true;
        resolvedValues.set(childKey, next);
      });
      if (!changed) return value;
      const copy: Record<string, unknown> = {};
      descriptors.forEach(([childKey, descriptor]) => {
        if ("value" in descriptor) {
          Object.defineProperty(copy, childKey, {
            ...descriptor,
            value: resolvedValues.get(childKey),
          });
        } else {
          Object.defineProperty(copy, childKey, descriptor);
        }
      });
      return copy;
    } finally {
      seen.delete(value);
    }
  }

  /**
   * @description Resolves a top-level environment key into a plain value.
   * @summary Looks up `key` in the hidden {@link ValuesSymbol} store of the given environment (defaulting to the singleton {@link Environment.instance}) so the configured seed value can be resolved through {@link Environment.resolvePlain} without reading the instance's proxy-backed property getters. If plain resolution throws, the raw stored value is returned as a fallback. When the key is not present in the hidden store, the key's own value on the instance is returned if the instance owns it, otherwise `undefined` is returned so unknown keys never trigger environment key composition.
   * @static
   * @param {string} key - The top-level key to resolve.
   * @param {unknown} [environment] - The environment instance to resolve from; defaults to the singleton environment.
   * @return {unknown} The resolved plain value, or `undefined` when the key is absent.
   */
  static resolve(key: string, environment?: unknown): unknown {
    const instance = (environment || Environment.instance<Environment<any>>()) as Environment<any>;
    const values = (instance as any)[ValuesSymbol] as
      | Record<string, unknown>
      | undefined;
    if (values && Object.prototype.hasOwnProperty.call(values, key)) {
      try {
        return Environment.resolvePlain(values[key], [key], new WeakSet());
      } catch {
        return values[key];
      }
    }
    if (!Object.prototype.hasOwnProperty.call(instance, key)) {
      return undefined;
    }
    return (instance as any)[key];
  }

  /**
   * @description Returns a proxy that enforces required environment variables.
   * @summary Accessing a property that resolves to `undefined` or an empty string when declared in the model will throw an error.
   * @return {EnvironmentInstance<T>} A proxy of the environment that enforces required variables.
   */
  orThrow(): EnvironmentInstance<T> {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const base = this;
    const modelRoot = (base as any)[ModelSymbol] as Record<string, any>;
    const parseRuntime = (raw: unknown) =>
      typeof raw !== "undefined" ? this.parseEnvValue(raw) : undefined;

    const missing = (key: string, empty: boolean = false) =>
      Environment.missingEnvError(key, empty);

    const createNestedProxy = (model: any, path: string[]): any => {
      const handler: ProxyHandler<any> = {
        get(_target, prop) {
          // Mirror buildEnvProxy: handle JS protocol methods so they are
          // never interpreted as env-var lookups (which would throw here).
          if (prop === Symbol.toPrimitive)
            return () => Environment.buildEnvKey(path);
          if (prop === "toString")
            return () => Environment.buildEnvKey(path);
          if (prop === "valueOf")
            return () => Environment.buildEnvKey(path);
          if (typeof prop === "symbol") return undefined;
          // orThrow-specific: these would otherwise fall through to the
          // missing-env throw below. Return undefined so JSON.stringify
          // (toJSON) and await (then) ignore the proxy, and constructor
          // reflects the real prototype.
          if (prop === "toJSON") return undefined;
          if (prop === "then") return undefined;
          if (prop === "constructor") return Object;
          if (Array.isArray(model) && prop === "length") return model.length;
          if (Array.isArray(model) && prop in Array.prototype) {
            const value = Reflect.get(model, prop, model);
            return typeof value === "function" ? value.bind(model) : value;
          }
          const nextPath = [...path, prop];
          const { key: envKey, value: runtimeRaw } =
            Environment.readRuntimeForPath(nextPath);
          if (typeof runtimeRaw === "string" && runtimeRaw.length === 0)
            throw missing(envKey, true);
          const runtimeValue = parseRuntime(runtimeRaw);
          if (typeof runtimeValue !== "undefined") {
            if (typeof runtimeValue === "string" && runtimeValue.length === 0)
              throw missing(envKey, true);
            return runtimeValue;
          }

          const hasProp =
            model && Object.prototype.hasOwnProperty.call(model, prop);
          if (!hasProp) throw missing(envKey);

          const modelValue = model[prop];
          if (typeof modelValue === "undefined") return undefined;
          if (modelValue === "") throw missing(envKey);

          if (Environment.isProxyableObject(modelValue)) {
            return createNestedProxy(modelValue, nextPath);
          }

          return modelValue;
        },
        ownKeys() {
          return model ? Reflect.ownKeys(model) : [];
        },
        getOwnPropertyDescriptor(_target, prop) {
          if (!model) return undefined;
          if (Object.prototype.hasOwnProperty.call(model, prop)) {
            return {
              enumerable: true,
              configurable: true,
            } as PropertyDescriptor;
          }
          return undefined;
        },
      };
      const target = Array.isArray(model) ? [] : {};
      return new Proxy(target, handler);
    };

    const handler: ProxyHandler<any> = {
      get(target, prop, receiver) {
        if (typeof prop !== "string")
          return Reflect.get(target, prop, receiver);
        const hasModelProp = Object.prototype.hasOwnProperty.call(
          modelRoot,
          prop
        );
        if (!hasModelProp) return Reflect.get(target, prop, receiver);

        const { key: envKey, value: runtimeRaw } =
          Environment.readRuntimeForPath([prop]);
        if (typeof runtimeRaw === "string" && runtimeRaw.length === 0)
          throw missing(envKey, true);
        const runtimeValue = parseRuntime(runtimeRaw);
        if (typeof runtimeValue !== "undefined") {
          if (typeof runtimeValue === "string" && runtimeValue.length === 0)
            throw missing(envKey, true);
          return runtimeValue;
        }

        const modelValue = modelRoot[prop];
        if (Environment.isProxyableObject(modelValue)) {
          return createNestedProxy(modelValue, [prop]);
        }

        if (typeof modelValue === "undefined")
          return Reflect.get(target, prop, receiver);

        const actual = Reflect.get(target, prop);
        if (typeof actual === "undefined" || actual === "")
          throw missing(envKey, actual === "");

        return actual;
      },
    };

    return new Proxy(base, handler) as EnvironmentInstance<T>;
  }

  /**
   * @protected
   * @static
   * @description Retrieves or creates the singleton instance of the Environment class.
   * @summary This method ensures that only one {@link Environment} instance is created, and wraps it in a proxy to compose ENV keys on demand.
   * @template E
   * @param {...unknown[]} args - Arguments that are forwarded to the factory when instantiating the singleton.
   * @return {E} The singleton environment instance.
   */
  protected static instance<E extends Environment<any>>(...args: unknown[]): E {
    if (!Environment._instance) {
      const base = Environment.factory(...args) as E;
      const proxied = new Proxy(base as any, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (value === EmptyValue) return undefined;
          // If the property exists on the instance but resolves to undefined, return undefined (no proxy)
          if (
            typeof prop === "string" &&
            Object.prototype.hasOwnProperty.call(target, prop)
          ) {
            if (typeof value === "undefined") return undefined;
          }
          if (typeof value !== "undefined") return value;
          if (typeof prop === "string") {
            // Avoid interfering with logging config lookups for optional fields like 'app'
            if (prop === "app") return undefined;
            return Environment.buildEnvProxy(undefined, [prop]);
          }
          return value;
        },
      });
      Environment._instance = proxied as any;
    }
    return Environment._instance as E;
  }

  // Instance-level override so chained calls to `.accumulate(...)` keep the
  // EnvironmentInstance typing (including `orThrow`) instead of falling back
  // to the ObjectAccumulator return type which lacks that method.
  public override accumulate<V extends object>(
    value: V
  ): T & V & ObjectAccumulator<T & V> & EnvironmentInstance<T & V> {
    // delegate to base behavior to define properties and update internal size
    super.accumulate(value as any);
    return this as unknown as T &
      V &
      ObjectAccumulator<T & V> &
      EnvironmentInstance<T & V>;
  }

  /**
   * @static
   * @description Accumulates the given value into the environment.
   * @summary This method adds new properties and hides raw descriptors to avoid leaking enumeration semantics.
   * @template V
   * @param {V} value - The object to merge into the environment.
   * @return {AccumulatedEnvironment<V>} The updated environment reference.
   */
  static accumulate<V extends object>(value: V): AccumulatedEnvironment<V> {
    const instance = Environment.instance<Environment<any>>();
    Object.keys(instance as any).forEach((key) => {
      const desc = Object.getOwnPropertyDescriptor(instance as any, key);
      if (desc && desc.configurable && desc.enumerable) {
        Object.defineProperty(instance as any, key, {
          ...desc,
          enumerable: false,
        });
      }
    });
    // Call the accumulator to attach properties, but always return the
    // proxied singleton `instance` so instance methods like `orThrow` are
    // preserved on every call to `Environment.accumulate`.
    instance.accumulate(value);
    // Also expose the ObjectAccumulator typing so chained accumulate calls
    // preserve the accumulated type information.
    return instance as unknown as AccumulatedEnvironment<V>;
  }

  /**
   * @description Retrieves a value using a dot-path key from the accumulated environment.
   * @summary This method delegates to the singleton instance to access stored configuration.
   * @param {string} key - The key to resolve from the environment store.
   * @return {unknown} The stored value that corresponds to the provided key.
   */
  static get(key: string) {
    return Environment._instance.get(key);
  }

  private static formatEnvSegment(segment: string) {
    return camelCasePattern.test(segment)
      ? toENVFormat(segment)
      : segment.toUpperCase();
  }

  private static buildEnvKey(path: string[]) {
    return path
      .map((segment) => Environment.formatEnvSegment(segment))
      .join(ENV_PATH_DELIMITER);
  }

  private static buildRawKey(path: string[]) {
    return path.join(ENV_PATH_DELIMITER);
  }

  private static readRuntimeForPath(path: string[]) {
    const formattedKey = Environment.buildEnvKey(path);
    const rawKey = Environment.buildRawKey(path);
    const runtimeFormatted = Environment.readRuntimeEnv(formattedKey);
    if (typeof runtimeFormatted !== "undefined") {
      return { key: formattedKey, value: runtimeFormatted };
    }
    if (rawKey !== formattedKey) {
      const runtimeRaw = Environment.readRuntimeEnv(rawKey);
      if (typeof runtimeRaw !== "undefined") {
        return { key: rawKey, value: runtimeRaw };
      }
    }
    return { key: formattedKey, value: undefined };
  }

  private static runtimeEnv() {
    if (isBrowser()) {
      return (
        globalThis as typeof globalThis & {
          [BrowserEnvKey]?: Record<string, unknown>;
        }
      )[BrowserEnvKey];
    }

    return (globalThis as any)?.process?.env as Record<string, unknown> | undefined;
  }

  private static getRuntimeChildKeys(path: string[]) {
    const env = Environment.runtimeEnv();
    if (!env) return [];

    const prefixes = [
      Environment.buildEnvKey(path),
      Environment.buildRawKey(path),
    ];
    const childKeys = new Set<string>();

    Object.keys(env).forEach((key) => {
      prefixes.forEach((prefix) => {
        if (!prefix) return;
        const fullPrefix = `${prefix}${ENV_PATH_DELIMITER}`;
        if (key.startsWith(fullPrefix)) {
          const remainder = key.slice(fullPrefix.length);
          const childKey = remainder.split(ENV_PATH_DELIMITER)[0];
          if (childKey) childKeys.add(childKey);
        }
      });
    });

    return [...childKeys];
  }

  private static hasRuntimePath(path: string[]) {
    const { value } = Environment.readRuntimeForPath(path);
    return typeof value !== "undefined" || Environment.getRuntimeChildKeys(path).length > 0;
  }

  /**
   * @description Builds a proxy that composes environment keys for nested properties.
   * @summary This allows chained property access to emit uppercase ENV identifiers, while honoring existing runtime overrides.
   * @param {any} current - The seed model segment to use when projecting nested structures.
   * @param {string[]} path - The accumulated path segments that lead to the proxy.
   * @return {any} A proxy that resolves environment values or composes additional proxies for deeper paths.
   */
  private static buildEnvProxy(current: any, path: string[]): any {
    const readEnv = (key: string): unknown => {
      return Environment.readRuntimeEnv(key);
    };

    const arrayIndexPattern = /^[0-9]+$/;
    const isArrayIndex = (prop: string | symbol): prop is string =>
      typeof prop === "string" && arrayIndexPattern.test(prop);

    const handler: ProxyHandler<any> = {
      get(_target, prop: string | symbol) {
        if (prop === Symbol.toPrimitive) {
          return () => Environment.buildEnvKey(path);
        }
        if (prop === "toString") {
          return () => Environment.buildEnvKey(path);
        }
        if (prop === "valueOf") {
          return () => Environment.buildEnvKey(path);
        }
        if (typeof prop === "symbol") return undefined;

        if (Array.isArray(current) && prop in Array.prototype) {
          const value = Reflect.get(current, prop, current);
          return typeof value === "function" ? value.bind(current) : value;
        }
        if (Array.isArray(current) && prop === "length") return current.length;
        const nextPath = [...path, prop];
        const composedKey = Environment.buildEnvKey(nextPath);
        const rawKey = Environment.buildRawKey(nextPath);

        // If an ENV value exists for this path, return it directly
        let envValue = readEnv(composedKey);
        if (typeof envValue === "undefined" && rawKey !== composedKey) {
          envValue = readEnv(rawKey);
        }
        if (typeof envValue !== "undefined")
          return Environment.parseRuntimeValue(envValue);

        const hasProp =
          !!current && Object.prototype.hasOwnProperty.call(current, prop);
        const nextModel = hasProp ? (current as any)[prop] : undefined;
        const hasRuntimeDescendant = Environment.hasRuntimePath(nextPath);

        if (Array.isArray(current) && isArrayIndex(prop)) {
          if (!hasProp) {
            return hasRuntimeDescendant
              ? Environment.buildEnvProxy(undefined, nextPath)
              : undefined;
          }
          if (Environment.isProxyableObject(nextModel))
            return Environment.buildEnvProxy(nextModel, nextPath);
          return Environment.parseRuntimeValue(nextModel);
        }

        const isNextObject = nextModel && typeof nextModel === "object";
        if (isNextObject && Environment.isProxyableObject(nextModel))
          return Environment.buildEnvProxy(nextModel, nextPath);

        if (hasProp && nextModel === "") return undefined;
        if (hasProp && typeof nextModel === "undefined") return undefined;

        if (hasProp) {
          return Environment.parseRuntimeValue(nextModel);
        }

        if (hasRuntimeDescendant) {
          return Environment.buildEnvProxy(undefined, nextPath);
        }

        // Always return a proxy for further path composition when no ENV value;
        // do not surface primitive model defaults here (this API is for key composition).
        return Environment.buildEnvProxy(undefined, nextPath);
      },
      ownKeys() {
        const keys = new Set<string | symbol>();
        if (current) {
          Reflect.ownKeys(current).forEach((key) => keys.add(key));
        }
        Environment.getRuntimeChildKeys(path).forEach((key) => keys.add(key));
        return [...keys];
      },
      getOwnPropertyDescriptor(_t, p) {
        if (current && Object.prototype.hasOwnProperty.call(current, p)) {
          return Reflect.getOwnPropertyDescriptor(current, p);
        }
        if (typeof p === "string" && Environment.hasRuntimePath([...path, p])) {
          return { enumerable: true, configurable: true } as PropertyDescriptor;
        }
        return undefined as any;
      },
    };

    const target = Array.isArray(current) ? [] : ({} as any);
    return new Proxy(target, handler);
  }

  /**
   * @static
   * @description Retrieves the keys of the environment, optionally converting them to ENV format.
   * @summary This method gets all keys in the environment, with an option to format them for environment variables.
   * @param {boolean} [toEnv=true] - Whether to convert the keys to ENV format.
   * @return {string[]} An array of keys from the environment.
   */
  static keys(toEnv: boolean = true): string[] {
    return Environment.instance()
      .keys()
      .map((k) => (toEnv ? toENVFormat(k) : k));
  }

  private static mergeModel(
    model: Record<string, any>,
    key: string,
    value: any
  ) {
    if (!model) return;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const existing = model[key];
      const target =
        existing && typeof existing === "object" && !Array.isArray(existing)
          ? existing
          : {};
      model[key] = target;
      Object.entries(value).forEach(([childKey, childValue]) => {
        Environment.mergeModel(target, childKey, childValue);
      });
      return;
    }
    model[key] = value;
  }

  private static readRuntimeEnv(key: string): unknown {
    if (isBrowser()) {
      const env = (
        globalThis as typeof globalThis & {
          [BrowserEnvKey]?: Record<string, unknown>;
        }
      )[BrowserEnvKey];
      return env ? env[key] : undefined;
    }
    return (globalThis as any)?.process?.env?.[key];
  }

  private static missingEnvError(key: string, empty: boolean): Error {
    const suffix = empty ? "an empty string" : "undefined";
    return new Error(
      `Environment variable ${key} is required but was ${suffix}.`
    );
  }
}

/**
 * @description A singleton environment instance that is seeded with the default logging configuration.
 * @summary This constant combines {@link DefaultLoggingConfig} with runtime environment variables to provide consistent logging defaults across platforms.
 * @const {AccumulatedEnvironment<any>} LoggedEnvironment
 * @memberOf module:Logging
 */
export const LoggedEnvironment = Environment.accumulate(
  Object.assign(
    {
      app: undefined as string | undefined,
    },
    DefaultLoggingConfig,
    {
      env:
        (isBrowser() && (globalThis as any)[BrowserEnvKey]
          ? (globalThis as any)[BrowserEnvKey]["NODE_ENV"]
          : (globalThis as any).process.env["NODE_ENV"]) || "development",
    }
  )
);
