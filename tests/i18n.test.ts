import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatMessage,
  MESSAGES,
  resolveUiLocale,
  t,
  translate,
  type MessageKey,
} from "../lib/i18n";

function extractPlaceholders(template: string): string[] {
  const matches = template.matchAll(/\{([a-zA-Z0-9_]+)\}/g);
  return Array.from(new Set(Array.from(matches, (m) => m[1]))).sort();
}

describe("i18n catalog and helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps identical non-empty key sets across en and ru", () => {
    const enKeys = Object.keys(MESSAGES.en).sort();
    const ruKeys = Object.keys(MESSAGES.ru).sort();

    expect(ruKeys).toEqual(enKeys);
    expect(enKeys.length).toBeGreaterThan(0);

    for (const key of enKeys as MessageKey[]) {
      expect(MESSAGES.en[key].trim(), `empty en value for ${key}`).not.toBe("");
      expect(MESSAGES.ru[key].trim(), `empty ru value for ${key}`).not.toBe("");
    }
  });

  it("keeps identical interpolation placeholders in en and ru", () => {
    for (const key of Object.keys(MESSAGES.en) as MessageKey[]) {
      const enVars = extractPlaceholders(MESSAGES.en[key]);
      const ruVars = extractPlaceholders(MESSAGES.ru[key]);
      expect(ruVars, `placeholder mismatch for ${key}`).toEqual(enVars);
    }
  });

  it("resolves explicit locale overrides", () => {
    expect(resolveUiLocale("ru")).toBe("ru");
    expect(resolveUiLocale("ru-RU")).toBe("ru");
    expect(resolveUiLocale("RU_ru")).toBe("ru");
    expect(resolveUiLocale("en-US")).toBe("en");
    expect(resolveUiLocale("de")).toBe("en");
  });

  it("prefers system locale over default English <html lang='en'>, while honoring non-English <html lang>", () => {
    vi.stubGlobal("document", { documentElement: { lang: "en" } });
    vi.stubGlobal("navigator", { languages: ["ru-RU", "en-US"], language: "ru-RU" });
    expect(resolveUiLocale(null)).toBe("ru");
    expect(resolveUiLocale("en-US")).toBe("en");

    vi.stubGlobal("document", { documentElement: { lang: "ru-RU" } });
    vi.stubGlobal("navigator", { languages: ["en-US"], language: "en-US" });
    expect(resolveUiLocale(null)).toBe("ru");

    vi.stubGlobal("document", { documentElement: { lang: "" } });
    vi.stubGlobal("navigator", { languages: ["ru"], language: "en-US" });
    expect(resolveUiLocale(null)).toBe("ru");

    vi.stubGlobal("document", undefined);
    vi.stubGlobal("navigator", { languages: [], language: "de-DE" });
    expect(resolveUiLocale(null)).toBe("en");
  });

  it("interpolates placeholders in formatMessage, translate, and t", () => {
    expect(formatMessage("Map unmapped ({count})", { count: 4 })).toBe("Map unmapped (4)");
    expect(formatMessage("Keep {missing}", {})).toBe("Keep {missing}");

    expect(translate("en", "settings.mappings.bulkMapButton", { count: 3 })).toBe(
      "Map unmapped (3)",
    );
    expect(translate("ru", "settings.mappings.bulkMapButton", { count: 3 })).toBe(
      "Привязать непривязанные (3)",
    );
    expect(
      translate("en", "startThread.linkFailed", { id: "DEV-42", error: "403 Forbidden" }),
    ).toBe("Thread created, failed to link DEV-42: 403 Forbidden");
    expect(
      translate("ru", "startThread.linkFailed", { id: "DEV-42", error: "403 Forbidden" }),
    ).toBe("Тред создан, не удалось привязать DEV-42: 403 Forbidden");

    vi.stubGlobal("document", { documentElement: { lang: "ru" } });
    expect(t("issue.openInYouTrack")).toBe("Открыть в YouTrack");
  });
});
