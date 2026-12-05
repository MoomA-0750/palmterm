// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { dictionaries, resolveLang, setLang, t } from "./i18n";

describe("t", () => {
  it("言語を切り替え、{name} を埋める", () => {
    setLang("ja");
    expect(t("uploading", { count: 3 })).toBe("アップロード中…（3件）");
    expect(document.documentElement.lang).toBe("ja");
    setLang("en");
    expect(t("uploading", { count: 3 })).toBe("Uploading… (3)");
    expect(t("closeWindow", { index: 1, name: "vim" })).toBe("Close window 1 (vim)");
    expect(document.documentElement.lang).toBe("en");
  });

  it("渡していない {name} はそのまま残す", () => {
    setLang("en");
    expect(t("uploading")).toBe("Uploading… ({count})");
  });
});

describe("resolveLang", () => {
  it("ja・en ならブラウザによらずその言語", () => {
    expect(resolveLang("ja", ["en-US"])).toBe("ja");
    expect(resolveLang("en", ["ja-JP"])).toBe("en");
  });

  it("auto ならブラウザがいちばん好む言語。日本語なら日本語、ほかは英語。分からなければ英語", () => {
    expect(resolveLang("auto", ["ja-JP", "en-US"])).toBe("ja");
    expect(resolveLang("auto", ["ja"])).toBe("ja");
    expect(resolveLang("auto", ["JA-jp"])).toBe("ja");
    expect(resolveLang("auto", ["en-US", "ja-JP"])).toBe("en");
    expect(resolveLang("auto", ["fr-FR", "ja"])).toBe("en");
    expect(resolveLang("auto", ["jv"])).toBe("en");
    expect(resolveLang("auto", [])).toBe("en");
    expect(resolveLang(undefined, ["ja-JP"])).toBe("ja");
  });
});

describe("辞書", () => {
  it("日本語と英語のキーがそろい、空の訳が無い", () => {
    expect(Object.keys(dictionaries.en).sort()).toEqual(Object.keys(dictionaries.ja).sort());
    for (const [lang, dict] of Object.entries(dictionaries)) {
      for (const [k, v] of Object.entries(dict)) expect(v, `${lang}:${k}`).not.toBe("");
    }
  });
});
