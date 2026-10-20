// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTheme, resolveTheme } from "./theme";

// index.html の <script id="boot">（最初に描く前に当てるもの）を、userAgent とタッチの点数を変えて動かす。
const html = readFileSync(join(import.meta.dirname, "../index.html"), "utf8");
const code = html.match(/<script id="boot">([\s\S]*?)<\/script>/)![1];
const boot = (userAgent: string, maxTouchPoints: number) => new Function("navigator", code)({ userAgent, maxTouchPoints });

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
const VIEWPORT = "width=device-width, initial-scale=1";

const viewport = () => document.querySelector('meta[name="viewport"]')!.getAttribute("content");
const themeColor = () => document.querySelector('meta[name="theme-color"]')!.getAttribute("content");

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("style");
  document.head.innerHTML = `<meta name="viewport" content="${VIEWPORT}" /><meta name="theme-color" content="#1e1e1e" />`;
});

describe("画面の端まで描くか（viewport-fit=cover）", () => {
  it("iPhone と、Mac を名乗る iPad では足す", () => {
    boot(IPHONE, 5);
    expect(viewport()).toBe(`${VIEWPORT}, viewport-fit=cover`);
    document.head.innerHTML = `<meta name="viewport" content="${VIEWPORT}" />`;
    boot(IPAD, 5);
    expect(viewport()).toBe(`${VIEWPORT}, viewport-fit=cover`);
  });

  it("Android とタッチの無い Mac では足さない。もうあれば重ねない", () => {
    boot(ANDROID, 5);
    expect(viewport()).toBe(VIEWPORT);
    boot(IPAD, 0);
    expect(viewport()).toBe(VIEWPORT);
    document.head.innerHTML = `<meta name="viewport" content="${VIEWPORT}, viewport-fit=cover" />`;
    boot(IPHONE, 5);
    expect(viewport()).toBe(`${VIEWPORT}, viewport-fit=cover`);
  });
});

describe("前に当てたテーマの背景色", () => {
  it("画面に当てたテーマを覚え、次に開いたとき設定が届く前から背景色と theme-color に当てる", () => {
    const term = document.createElement("div");
    applyTheme(resolveTheme("light").theme, document.documentElement, term);
    document.documentElement.removeAttribute("style");
    document.head.innerHTML = `<meta name="viewport" content="${VIEWPORT}" /><meta name="theme-color" content="#1e1e1e" />`;

    boot(IPHONE, 5);
    expect(document.documentElement.style.getPropertyValue("--bg")).toBe("#ffffff");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(themeColor()).toBe("#ffffff");
  });

  it("覚えていなければ（初めて開いたとき）、壊れていれば、index.html の既定のまま", () => {
    boot(ANDROID, 5);
    expect(document.documentElement.style.getPropertyValue("--bg")).toBe("");
    expect(themeColor()).toBe("#1e1e1e");
    localStorage.setItem("palmterm.themeBg", "{");
    boot(ANDROID, 5);
    expect(themeColor()).toBe("#1e1e1e");
  });
});
