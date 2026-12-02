import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createFileTokenStore,
  createMemoryTokenStore,
  createTokenStoreForDatabase,
} from "../lib/token-store";

describe("createMemoryTokenStore", () => {
  it("supports set, get, readAll, delete, and defensive copies", async () => {
    const store = createMemoryTokenStore({ work: "  perm:initial  ", empty: "   " });
    expect(await store.readAll()).toEqual({ work: "perm:initial" });
    expect(await store.get("work")).toBe("perm:initial");
    expect(await store.get("empty")).toBeNull();
    expect(await store.get("missing")).toBeNull();

    // Mutating the returned map does not mutate internal state.
    const snapshot = await store.readAll();
    snapshot.work = "tampered";
    expect(await store.get("work")).toBe("perm:initial");

    await store.set("personal", "  perm:second  ");
    expect(await store.get("personal")).toBe("perm:second");

    await store.delete("work");
    expect(await store.get("work")).toBeNull();
    expect(await store.readAll()).toEqual({ personal: "perm:second" });
  });
});

describe("createFileTokenStore", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "bb-yt-tokens-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("persists tokens with restricted POSIX permissions and supports delete", async () => {
    const secretsDir = join(tempDir, "secrets");
    const filePath = join(secretsDir, "tokens.json");
    const store = createFileTokenStore({ filePath });

    expect(await store.readAll()).toEqual({});
    expect(await store.get("work")).toBeNull();

    await store.set("work", "  perm:work-123  ");
    await store.set("personal", "perm:personal-456");

    expect(await store.get("work")).toBe("perm:work-123");
    expect(await store.readAll()).toEqual({
      work: "perm:work-123",
      personal: "perm:personal-456",
    });

    if (process.platform !== "win32") {
      const dirStat = await stat(secretsDir);
      const fileStat = await stat(filePath);
      expect(dirStat.mode & 0o777).toBe(0o700);
      expect(fileStat.mode & 0o777).toBe(0o600);
    }

    await store.delete("work");
    expect(await store.get("work")).toBeNull();
    expect(await store.readAll()).toEqual({ personal: "perm:personal-456" });
  });

  it("serializes concurrent set and delete calls without losing entries", async () => {
    const filePath = join(tempDir, "secrets", "tokens.json");
    const store = createFileTokenStore({ filePath });

    const count = 15;
    await Promise.all(
      Array.from({ length: count }, (_, idx) => store.set(`inst-${idx}`, `perm:tok-${idx}`)),
    );

    const all = await store.readAll();
    expect(Object.keys(all)).toHaveLength(count);
    for (let idx = 0; idx < count; idx++) {
      expect(all[`inst-${idx}`]).toBe(`perm:tok-${idx}`);
    }

    await Promise.all([store.delete("inst-0"), store.set("inst-extra", "perm:extra")]);
    expect(await store.get("inst-0")).toBeNull();
    expect(await store.get("inst-extra")).toBe("perm:extra");
    expect(Object.keys(await store.readAll())).toHaveLength(count);
  });

  it("recovers from corrupted JSON and overwrites cleanly", async () => {
    const secretsDir = join(tempDir, "secrets");
    const filePath = join(secretsDir, "tokens.json");
    await mkdir(secretsDir, { recursive: true });
    await writeFile(filePath, "{not valid json", "utf8");

    const store = createFileTokenStore({ filePath });
    expect(await store.readAll()).toEqual({});
    expect(await store.get("work")).toBeNull();

    await store.set("work", "perm:recovered");
    expect(await store.get("work")).toBe("perm:recovered");
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({ work: "perm:recovered" });
  });

  it("migrates once from legacy instanceTokensJson and persists to tokens.json", async () => {
    const secretsDir = join(tempDir, "secrets");
    const filePath = join(secretsDir, "tokens.json");
    const legacyFilePath = join(secretsDir, "instanceTokensJson");
    await mkdir(secretsDir, { recursive: true });
    await writeFile(
      legacyFilePath,
      JSON.stringify({ work: "perm:legacy-1", empty: "  " }),
      "utf8",
    );

    const store = createFileTokenStore({ filePath, legacyFilePath });
    expect(await store.readAll()).toEqual({ work: "perm:legacy-1" });
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual({ work: "perm:legacy-1" });

    // Updating the legacy file afterwards has no effect because tokens.json now exists.
    await writeFile(legacyFilePath, JSON.stringify({ work: "perm:legacy-2" }), "utf8");
    expect(await store.get("work")).toBe("perm:legacy-1");

    // Even if tokens.json is deleted externally, the same store instance migrates only once.
    await rm(filePath);
    expect(await store.readAll()).toEqual({});
  });

  it("selects memory or file token store based on database name", async () => {
    const memEmpty = createTokenStoreForDatabase("");
    await memEmpty.set("work", "perm:mem-1");
    expect(await memEmpty.get("work")).toBe("perm:mem-1");

    const memSqlite = createTokenStoreForDatabase(":memory:");
    await memSqlite.set("work", "perm:mem-2");
    expect(await memSqlite.get("work")).toBe("perm:mem-2");

    const dbPath = join(tempDir, "data", "plugin.db");
    const fileBacked = createTokenStoreForDatabase(dbPath);
    await fileBacked.set("work", "perm:file-1");

    const persisted = JSON.parse(
      await readFile(join(tempDir, "data", "secrets", "tokens.json"), "utf8"),
    );
    expect(persisted).toEqual({ work: "perm:file-1" });
  });
});
