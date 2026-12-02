import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface TokenStore {
  readAll(): Promise<Record<string, string>>;
  get(instanceId: string): Promise<string | null>;
  set(instanceId: string, token: string): Promise<void>;
  delete(instanceId: string): Promise<void>;
}

export interface FileTokenStoreOptions {
  filePath: string;
  legacyFilePath?: string | null;
}

function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

function normalizeTokenMap(source: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string" && value.trim().length > 0) {
      out[key] = value.trim();
    }
  }
  return out;
}

function parseTokenMap(raw: string | undefined): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return normalizeTokenMap(parsed as Record<string, unknown>);
  } catch {
    return {};
  }
}

function isEnoent(cause: unknown): boolean {
  return Boolean(
    cause &&
      typeof cause === "object" &&
      "code" in cause &&
      (cause as NodeJS.ErrnoException).code === "ENOENT",
  );
}

export function createMemoryTokenStore(initial?: Record<string, string>): TokenStore {
  const tokens: Record<string, string> = initial ? normalizeTokenMap(initial) : {};

  return {
    async readAll(): Promise<Record<string, string>> {
      return { ...tokens };
    },
    async get(instanceId: string): Promise<string | null> {
      return tokens[instanceId] ?? null;
    },
    async set(instanceId: string, token: string): Promise<void> {
      const trimmed = token.trim();
      if (trimmed.length > 0) {
        tokens[instanceId] = trimmed;
      } else {
        delete tokens[instanceId];
      }
    },
    async delete(instanceId: string): Promise<void> {
      delete tokens[instanceId];
    },
  };
}

export function createFileTokenStore(options: FileTokenStoreOptions): TokenStore {
  const { filePath, legacyFilePath = null } = options;
  const dirPath = dirname(filePath);
  const enqueue = createSerialQueue();
  let legacyChecked = false;

  async function persistMap(map: Record<string, string>): Promise<void> {
    await mkdir(dirPath, { recursive: true, mode: 0o700 });
    await chmod(dirPath, 0o700).catch(() => undefined);
    const tmpPath = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
    try {
      await writeFile(tmpPath, JSON.stringify(map), { encoding: "utf8", mode: 0o600 });
      await chmod(tmpPath, 0o600).catch(() => undefined);
      await rename(tmpPath, filePath);
    } catch (cause) {
      await unlink(tmpPath).catch(() => undefined);
      throw cause;
    }
  }

  async function readFromDisk(): Promise<{ map: Record<string, string>; missing: boolean }> {
    try {
      const raw = await readFile(filePath, "utf8");
      return { map: parseTokenMap(raw), missing: false };
    } catch (cause) {
      return { map: {}, missing: isEnoent(cause) };
    }
  }

  // Must run inside the serial queue so migration and writes stay ordered.
  async function loadOrMigrateUnlocked(): Promise<Record<string, string>> {
    const { map, missing } = await readFromDisk();
    if (!missing) {
      legacyChecked = true;
      return map;
    }
    if (legacyFilePath && !legacyChecked) {
      legacyChecked = true;
      try {
        const legacyRaw = await readFile(legacyFilePath, "utf8");
        const migrated = parseTokenMap(legacyRaw);
        if (Object.keys(migrated).length > 0) {
          await persistMap(migrated).catch(() => undefined);
        }
        return migrated;
      } catch {
        return {};
      }
    }
    return {};
  }

  async function readAll(): Promise<Record<string, string>> {
    const { map, missing } = await readFromDisk();
    if (!missing || !legacyFilePath || legacyChecked) {
      return map;
    }
    return enqueue(() => loadOrMigrateUnlocked());
  }

  return {
    readAll,
    async get(instanceId: string): Promise<string | null> {
      const map = await readAll();
      return map[instanceId] ?? null;
    },
    async set(instanceId: string, token: string): Promise<void> {
      await enqueue(async () => {
        const map = await loadOrMigrateUnlocked();
        const trimmed = token.trim();
        if (trimmed.length > 0) {
          map[instanceId] = trimmed;
        } else {
          delete map[instanceId];
        }
        await persistMap(map);
      });
    },
    async delete(instanceId: string): Promise<void> {
      await enqueue(async () => {
        const map = await loadOrMigrateUnlocked();
        delete map[instanceId];
        await persistMap(map);
      });
    },
  };
}

export function createTokenStoreForDatabase(dbName: string): TokenStore {
  const trimmed = dbName.trim();
  if (!trimmed || trimmed === ":memory:") {
    return createMemoryTokenStore();
  }
  const secretsDir = join(dirname(trimmed), "secrets");
  return createFileTokenStore({
    filePath: join(secretsDir, "tokens.json"),
    legacyFilePath: join(secretsDir, "instanceTokensJson"),
  });
}
