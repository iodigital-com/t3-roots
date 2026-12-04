import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import { defineSecretProviderDriver } from "@t3tools/secret-provider-core/server/driver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { ChildProcess } from "effect/process";

import {
  definition,
  parseEnvironmentReference,
  type OnePasswordAccount,
} from "../shared/definition.ts";

const ONE_PASSWORD_BINARY = "op";
// Bounds each prompt long enough to reach for a fingerprint reader, short enough not to wedge a rebuild.
const READ_TIMEOUT = Duration.seconds(45);

type OnePasswordFailureCategory =
  | "app_unavailable"
  | "cli_integration_disabled"
  | "authorization_failed"
  | "cancelled"
  | "not_signed_in"
  | "timeout"
  | "unknown";

interface OnePasswordFailure {
  readonly category: OnePasswordFailureCategory;
  readonly fatal: boolean;
  readonly message?: string | undefined;
}

const FAILURE_MESSAGES: Readonly<Record<Exclude<OnePasswordFailureCategory, "unknown">, string>> = {
  app_unavailable:
    "1Password desktop app is not running or CLI integration is off. Start and unlock 1Password, then refresh providers.",
  cli_integration_disabled:
    "1Password CLI integration is disabled. Enable it in 1Password Settings → Developer, then refresh providers.",
  authorization_failed:
    "1Password authorization failed or was not approved. Unlock 1Password and approve the prompt, then refresh providers.",
  cancelled:
    "1Password approval was cancelled. Approve the prompt in 1Password, then refresh providers.",
  not_signed_in:
    "1Password CLI is not signed in to the configured account. Unlock 1Password and check CLI integration, then refresh providers.",
  timeout:
    "1Password did not answer in time (check for a waiting prompt in the system tray). Unlock 1Password, then refresh providers.",
};

// Classify `op` stderr into a fixed safe category without ever returning raw CLI output.
const classifyOnePasswordStderr = (stderr: string): OnePasswordFailure => {
  if (
    /cannot connect to 1password app|make sure it is running|could not connect to 1password/i.test(
      stderr,
    )
  ) {
    return { category: "app_unavailable", fatal: true, message: FAILURE_MESSAGES.app_unavailable };
  }
  if (/cli integration|desktop app integration/i.test(stderr)) {
    return {
      category: "cli_integration_disabled",
      fatal: true,
      message: FAILURE_MESSAGES.cli_integration_disabled,
    };
  }
  if (/cancel(?:led|ed)|dismissed|denied|user rejected|aborted/i.test(stderr)) {
    return { category: "cancelled", fatal: true, message: FAILURE_MESSAGES.cancelled };
  }
  if (/timed?\s*out|deadline/i.test(stderr)) {
    return { category: "timeout", fatal: true, message: FAILURE_MESSAGES.timeout };
  }
  if (
    /prompterror|biometric|authorization|authorizing|touch id|windows hello|account is locked|vault is locked|unlock/i.test(
      stderr,
    )
  ) {
    return {
      category: "authorization_failed",
      fatal: true,
      message: FAILURE_MESSAGES.authorization_failed,
    };
  }
  if (/not signed in|no accounts|account .* not found/i.test(stderr)) {
    return { category: "not_signed_in", fatal: true, message: FAILURE_MESSAGES.not_signed_in };
  }
  return { category: "unknown", fatal: false };
};

const TIMEOUT_FAILURE: OnePasswordFailure = {
  category: "timeout",
  fatal: true,
  message: FAILURE_MESSAGES.timeout,
};

// On Windows, 1Password refuses to show its approval prompt to `op` started by the desktop app's
// Electron backend (`promptError`), but shows it when native Node starts `op`. The bridge only
// relays arguments, environment, output and exit code.
const WINDOWS_BRIDGE_SCRIPT = `const { spawn } = require("node:child_process");
const [command, ...args] = process.argv.slice(1);
const child = spawn(command, args, { stdio: "inherit", windowsHide: true });
child.on("error", () => process.exit(127));
child.on("exit", (code) => process.exit(code ?? 1));`;

const withWindowsBridge = Effect.fn("OnePasswordDriver.withWindowsBridge")(function* (
  spawnCommand: { readonly command: string; readonly args: ReadonlyArray<string> },
  environment: NodeJS.ProcessEnv | undefined,
) {
  const hostEnvironment = yield* HostProcess.Environment;
  if (
    !(yield* HostProcess.isWindows) ||
    (environment ?? hostEnvironment).ELECTRON_RUN_AS_NODE !== "1"
  ) {
    return undefined;
  }
  const node = yield* resolveSpawnCommand(
    "node",
    ["-e", WINDOWS_BRIDGE_SCRIPT, "--", spawnCommand.command, ...spawnCommand.args],
    environment ? { env: environment } : {},
  );
  // Without a native Node on PATH, launch `op` directly as before.
  if (node.shell || !/^(?:[A-Za-z]:)?[\\/]/.test(node.command)) return undefined;
  return node;
});

// `--cache=false` skips the `op daemon`, which hangs on prompts a background server cannot show.
const runOnePassword = Effect.fn("OnePasswordDriver.runOnePassword")(function* (
  args: ReadonlyArray<string>,
  environment?: NodeJS.ProcessEnv,
) {
  const direct = yield* resolveSpawnCommand(
    ONE_PASSWORD_BINARY,
    ["--cache=false", ...args],
    environment ? { env: environment } : {},
  );
  const spawnCommand =
    (direct.shell ? undefined : yield* withWindowsBridge(direct, environment)) ?? direct;
  return yield* spawnAndCollect(
    ONE_PASSWORD_BINARY,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      shell: spawnCommand.shell,
      ...(environment
        ? {
            env: Object.fromEntries(
              Object.entries(environment).flatMap(([name, value]) =>
                value === undefined ? [] : [[name, Redacted.make(value)]],
              ),
            ),
            extendEnv: false,
          }
        : {}),
    }),
  );
});

// A secret is passed on verbatim; surrounding whitespace can be part of it.
const nonEmpty = (value: string) => (value.trim().length > 0 ? value : undefined);

const CAPTURE_SCRIPT = `const { names } = JSON.parse(process.argv.at(-1));
const values = Object.fromEntries(names.map(name => {
  const value = Object.hasOwn(process.env, name) ? process.env[name] : undefined;
  return [name, typeof value === 'string' && value.trim() && !value.startsWith('op://') ? value : null];
}));
process.stdout.write(JSON.stringify(values));`;
const encodeCaptureRequest = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ names: Schema.Array(Schema.String) })),
);
const parseCaptureValues = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
);

type EnvironmentVariables = ReadonlyArray<readonly [environmentId: string, variables: Set<string>]>;

// `op run` takes several Environments in one call, so one unlock reads them all. A variable in two
// Environments would take the last one's value, so those go in separate calls.
const groupWithoutOverlap = (environments: Map<string, Set<string>>) => {
  const groups: Array<Array<readonly [string, Set<string>]>> = [];
  for (const entry of environments) {
    const fits = groups.find((group) =>
      group.every(([, variables]) => [...entry[1]].every((name) => !variables.has(name))),
    );
    if (fits) fits.push(entry);
    else groups.push([entry]);
  }
  return groups;
};

const readEnvironment = Effect.fn("OnePasswordDriver.readEnvironment")(function* (
  account: OnePasswordAccount,
  environments: EnvironmentVariables,
  itemReferences: ReadonlyArray<string>,
  selectedVariables: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const nonce = (yield* (yield* SecureRandom.SecureRandom).uuidV4()).replaceAll("-", "");
  const selected = itemReferences.map((reference, index) => ({
    name: `T3_OP_ITEM_${nonce}_${index}`,
    reference,
  }));
  const removed = new Set(selectedVariables.map((name) => name.toUpperCase()));
  const environment = Object.fromEntries(
    Object.entries(yield* HostProcess.Environment).filter(
      ([name, value]) =>
        !removed.has(name.toUpperCase()) &&
        name.toUpperCase() !== "NODE_OPTIONS" &&
        !value?.startsWith("op://"),
    ),
  );
  for (const { name, reference } of selected) environment[name] = reference;
  const variables = environments.flatMap(([environmentId, names]) =>
    [...names].map((name) => ({ name, reference: `op-env://${environmentId}/${name}` })),
  );
  const names = [...variables, ...selected].map(({ name }) => name);
  const helperPath = yield* fileSystem.makeTempFileScoped({
    prefix: "t3code-op-capture-",
    suffix: ".cjs",
  });
  yield* fileSystem.writeFileString(helperPath, CAPTURE_SCRIPT);
  // SEA executables run their embedded application; only Node/Electron can run the fixed helper.
  const executable = (yield* HostProcess.IsExecutable) ? "node" : yield* HostProcess.ExecutablePath;
  const helperCommand = yield* resolveSpawnCommand(
    executable,
    [helperPath, yield* encodeCaptureRequest({ names })],
    { env: environment },
  );
  if (helperCommand.shell) return undefined;
  const result = yield* runOnePassword(
    [
      "run",
      `--account=${account}`,
      "--no-masking",
      ...environments.flatMap(([environmentId]) => ["--environment", environmentId]),
      "--",
      helperCommand.command,
      ...helperCommand.args,
    ],
    environment,
  );
  const decoded = parseCaptureValues(result.stdout);
  if (result.code !== 0 || Option.isNone(decoded)) {
    const classified = classifyOnePasswordStderr(result.stderr);
    // `op run` exits with code 9 when 1Password rejects or fails to authorize before running the child.
    const failure: OnePasswordFailure =
      !classified.fatal && result.code === 9
        ? {
            category: "authorization_failed",
            fatal: true,
            message: FAILURE_MESSAGES.authorization_failed,
          }
        : classified;
    yield* Effect.logWarning("Could not read 1Password Environments", {
      stage: "environment",
      exitCode: result.code,
      environments: environments.length,
      reason: failure.category,
    });
    return { failure } as const;
  }
  const values = decoded.value;
  if (Object.keys(values).length !== names.length)
    return { failure: { category: "unknown", fatal: false } } as const;
  const captured = new Map<string, string | undefined>();
  for (const name of names) {
    if (!Object.hasOwn(values, name))
      return { failure: { category: "unknown", fatal: false } } as const;
    const value = values[name];
    if (value === null) {
      captured.set(name, undefined);
      continue;
    }
    if (typeof value !== "string" || !nonEmpty(value) || value.startsWith("op://"))
      return { failure: { category: "unknown", fatal: false } } as const;
    captured.set(name, value);
  }
  return {
    values: new Map(
      [...variables, ...selected].map(
        ({ name, reference }) => [reference, captured.get(name)] as const,
      ),
    ),
  } as const;
}, Effect.scoped);

const readOne = Effect.fn("OnePasswordDriver.readOne")(function* (
  account: OnePasswordAccount,
  reference: string,
) {
  const result = yield* runOnePassword(["read", `--account=${account}`, "--no-newline", reference]);
  if (result.code !== 0) {
    const failure = classifyOnePasswordStderr(result.stderr);
    yield* Effect.logWarning("Could not read secret from 1Password", {
      stage: "read",
      exitCode: result.code,
      reason: failure.category,
    });
    return { failure } as const;
  }
  return { value: nonEmpty(result.stdout) } as const;
});

// One `op inject` costs one unlock for every reference in the template. `op` ignores piped stdin
// from Node, so the template goes through a temp file. A random separator after every reference
// keeps one secret from shifting the others, and leaves any trailing newline outside the values.
const readTogether = Effect.fn("OnePasswordDriver.readTogether")(function* (
  account: OnePasswordAccount,
  references: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const separator = `__t3-secret-${yield* (yield* SecureRandom.SecureRandom).uuidV4()}__`;
  const templatePath = yield* fileSystem.makeTempFileScoped({ prefix: "t3code-op-inject-" });
  yield* fileSystem.writeFileString(
    templatePath,
    references.map((reference) => `{{ ${reference} }}${separator}`).join(""),
  );
  const result = yield* runOnePassword(["inject", `--account=${account}`, "-i", templatePath]);
  const values = result.stdout.split(separator);
  const trailing = values.pop();
  if (
    result.code !== 0 ||
    values.length !== references.length ||
    trailing === undefined ||
    trailing.trim().length > 0
  ) {
    const failure = classifyOnePasswordStderr(result.stderr);
    yield* Effect.logWarning("Could not batch-read secrets from 1Password", {
      stage: "inject",
      exitCode: result.code,
      references: references.length,
      reason: failure.category,
    });
    return { failure } as const;
  }
  return { values: values.map(nonEmpty) } as const;
}, Effect.scoped);

const recover = <A, E extends { readonly _tag: string }, R>(
  stage: "read" | "inject" | "environment",
  effect: Effect.Effect<A | undefined, E, R>,
) =>
  effect.pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not run 1Password", { stage, error: error._tag }).pipe(
        Effect.as(undefined),
      ),
    ),
  );

const readItems = Effect.fn("OnePasswordDriver.readItems")(function* (
  account: OnePasswordAccount,
  references: ReadonlyArray<string>,
  values: Map<string, string | undefined>,
) {
  if (references.length > 1) {
    const together = yield* recover("inject", readTogether(account, references));
    if (together && "values" in together) {
      for (const [index, reference] of references.entries())
        values.set(reference, together.values[index]);
      return undefined;
    }
    if (together?.failure.fatal) return together.failure;
  }
  for (const reference of references) {
    const single = yield* recover("read", readOne(account, reference));
    if (single && "value" in single) {
      values.set(reference, single.value);
      continue;
    }
    values.set(reference, undefined);
    if (single?.failure.fatal) return single.failure;
  }
  return undefined;
});

const readWithDiagnostics = Effect.fn("OnePasswordDriver.read")(function* (
  { account }: { readonly account: OnePasswordAccount },
  references: ReadonlyArray<string>,
) {
  const environments = new Map<string, Set<string>>();
  const items = new Set<string>();
  for (const reference of references) {
    const parsed = parseEnvironmentReference(reference);
    if (!parsed) {
      items.add(reference);
      continue;
    }
    const variables = environments.get(parsed.environmentId) ?? new Set<string>();
    variables.add(parsed.variable);
    environments.set(parsed.environmentId, variables);
  }
  const values = new Map<string, string | undefined>();
  let fatalFailure: OnePasswordFailure | undefined;
  // One deadline covers every Environment, the batch and the fallback; a reference not read by
  // then is unreadable.
  const outcome = yield* Effect.gen(function* () {
    if (environments.size === 0) {
      fatalFailure = yield* readItems(account, references, values);
      return;
    }
    const selectedVariables = [...environments.values()].flatMap((variables) => [...variables]);
    let includeItems = true;
    for (const group of groupWithoutOverlap(environments)) {
      const attachedItems = includeItems ? [...items] : [];
      includeItems = false;
      const captured = yield* recover(
        "environment",
        readEnvironment(account, group, attachedItems, selectedVariables),
      );
      if (captured && "values" in captured) {
        for (const [reference, value] of captured.values) values.set(reference, value);
      } else if (captured?.failure.fatal) {
        fatalFailure = captured.failure;
        break;
      } else if (attachedItems.length > 0) {
        fatalFailure = yield* readItems(account, attachedItems, values);
        if (fatalFailure?.fatal) break;
      }
    }
  }).pipe(Effect.timeoutOption(READ_TIMEOUT));
  if (Option.isNone(outcome)) {
    yield* Effect.logWarning("1Password did not answer in time", {
      references: references.length,
    });
    fatalFailure ??= TIMEOUT_FAILURE;
  }
  return {
    values: references.map((reference) => values.get(reference)),
    ...(fatalFailure?.message ? { error: fatalFailure.message } : {}),
  };
});

export const driver = defineSecretProviderDriver({
  kind: definition.kind,
  definition,
  read: (config, references) =>
    readWithDiagnostics(config, references).pipe(Effect.map((result) => result.values)),
  readWithDiagnostics,
});
