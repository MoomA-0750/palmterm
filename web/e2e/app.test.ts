// @vitest-environment node
// 実際のブラウザ（chromium）で画面を動かす通しのテスト。先に `make` で ../palmterm を作っておく。
// palmterm は、このテストだけの tmux サーバー（TMUX_TMPDIR を分ける、シェルは /bin/sh）と
// 一時ディレクトリの設定ファイル・アップロード先で動かすので、ふだんの環境には触れない。

import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { type Browser, type CDPSession, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const BINARY = resolve(__dirname, "../../palmterm");
const CHROMIUM = process.env.CHROMIUM ?? "/usr/bin/chromium";
const SESSION = "e2e";

const dir = mkdtempSync(join(tmpdir(), "palmterm-e2e-"));
const tmuxDir = mkdtempSync("/tmp/pt-e2e-"); // tmux のソケットのパスは短くないといけない
const configPath = join(dir, "config.toml");
const uploadDir = join(dir, "uploads");
// XDG_CONFIG_HOME も一時ディレクトリにする（LAN 用の証明書をふだんの ~/.config に作らない）。
// XDG_RUNTIME_DIR も分ける（ブラウザの受け渡しのソケットと palmterm-open をそこに作る）。
// XDG_DATA_HOME も分ける（PC に入っているフォントとして、テスト用のフォントを fonts に置く）。
const env = { ...process.env, TMUX_TMPDIR: tmuxDir, TMUX: "", SHELL: "/bin/sh", ENV: "", PS1: "$ ", XDG_CONFIG_HOME: dir, XDG_RUNTIME_DIR: tmuxDir, XDG_DATA_HOME: join(dir, "data") };
// ブラウザ（スマホ）にだけ入っているフォントの置き場所。
const browserData = join(dir, "browser-data");

/**
 * テスト用のフォント：JetBrains Mono の WOFF を TrueType に戻し、名前を family（14文字）に付け替えたもの。
 * 名前の長さが同じなので、名前の所を書き換えるだけで済む。subset は持つ文字（latin は英字だけ、cyrillic はキリル文字だけ）。
 */
function testFont(family: string, subset: "latin" | "cyrillic" = "latin"): Buffer {
  if (family.length !== 14) throw new Error("名前は JetBrains Mono と同じ14文字にする");
  const woff = readFileSync(resolve(__dirname, `../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-${subset}-400-normal.woff`));
  const n = woff.readUInt16BE(12);
  const tables = Array.from({ length: n }, (_, i) => {
    const e = 44 + 20 * i;
    const [offset, comp, orig] = [woff.readUInt32BE(e + 4), woff.readUInt32BE(e + 8), woff.readUInt32BE(e + 12)];
    const raw = woff.subarray(offset, offset + comp);
    return { tag: woff.subarray(e, e + 4), checksum: woff.readUInt32BE(e + 16), data: comp < orig ? inflateSync(raw) : raw };
  });
  const head = Buffer.alloc(12 + 16 * n);
  woff.copy(head, 0, 4, 8); // 元の形式（TrueType）
  head.writeUInt16BE(n, 4);
  const parts: Buffer[] = [head];
  let at = head.length;
  tables.forEach((t, i) => {
    t.tag.copy(head, 12 + 16 * i);
    head.writeUInt32BE(t.checksum, 12 + 16 * i + 4);
    head.writeUInt32BE(at, 12 + 16 * i + 8);
    head.writeUInt32BE(t.data.length, 12 + 16 * i + 12);
    const padded = Buffer.alloc((t.data.length + 3) & ~3);
    t.data.copy(padded);
    parts.push(padded);
    at += padded.length;
  });
  const font = Buffer.concat(parts);
  for (const [from, to] of [
    [Buffer.from("JetBrains Mono", "utf16le").swap16(), Buffer.from(family, "utf16le").swap16()],
    [Buffer.from("JetBrains Mono"), Buffer.from(family)],
  ]) {
    for (let i = font.indexOf(from); i >= 0; i = font.indexOf(from, i + 1)) to.copy(font, i);
  }
  return font;
}
mkdirSync(join(dir, "data", "fonts"), { recursive: true });
writeFileSync(join(dir, "data", "fonts", "PalmtermProbe-Regular.ttf"), testFont("Palmterm Probe"));
writeFileSync(join(dir, "data", "fonts", "PalmtermCyril-Regular.ttf"), testFont("Palmterm Cyril", "cyrillic"));
mkdirSync(join(dir, "myfonts"));
writeFileSync(join(dir, "myfonts", "files.ttf"), testFont("Palmterm Files"));
mkdirSync(join(browserData, "fonts"), { recursive: true });
writeFileSync(join(browserData, "fonts", "PalmtermLocal-Regular.ttf"), testFont("Palmterm Local"));

let server: ChildProcess;
let browser: Browser;
let page: Page;
let base = "";
let lanBase = "";

function tmux(...args: string[]): string {
  return execFileSync("tmux", args, { env, encoding: "utf8" }).trimEnd();
}

async function freePort(): Promise<number> {
  return new Promise((ok) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => ok(port));
    });
  });
}

async function waitUntil(what: string, cond: () => boolean | Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`待っても ${what} になりませんでした`);
}

// tmux の問い合わせに端末（wterm）が自分で返す答え（画面の大きさ・カーソルの位置など）。入力ではないので除く。
const TERMINAL_REPLY = /^\x1b(\[[?>]?[\d;]*[tcnR]|\][^\x07]*(\x07|\x1b\\)|P.*\x1b\\)$/s;

/** 画面が端末に送った入力（バイナリのフレーム）を、送った順に文字列で返す。 */
async function sent(): Promise<string[]> {
  const all = await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent);
  return all.filter((s) => !TERMINAL_REPLY.test(s));
}
async function clearSent() {
  await page.evaluate(() => ((window as unknown as { __sent: string[] }).__sent.length = 0));
}

/** キーバーのボタン（表示か読み上げ名で探す）。 */
function key(label: string) {
  return page.locator(`#keybar button:text-is("${label}"), #keybar button[aria-label="${label}"]`).first();
}

/** palmterm url で、新しい使い捨てのログイン用の URL を出させる（at は URL の頭。base か lanBase）。 */
function loginURL(at = base): string {
  const out = execFileSync(BINARY, ["url", "-no-qr"], { env, encoding: "utf8" });
  const url = out.split("\n").find((l) => l.startsWith(`${at}/auth?token=`));
  if (!url) throw new Error(`palmterm url に ${at} の URL がありません:\n${out}`);
  return url;
}

/** 使い捨てのログイン用の URL を開き、「ログイン」ボタンを押してログインする。 */
async function login(p: Page, at = base) {
  await p.goto(loginURL(at));
  await p.locator('#login button[type="submit"]').click();
  await p.waitForURL(`${at}/`);
}

async function openPage() {
  await page.goto(`${base}/`);
  await page.waitForFunction(() => document.querySelector(".term-row") !== null);
  await waitUntil("つながる", async () => (await page.locator("#status").isHidden()) && tmux("list-clients").includes(SESSION));
}

/** tmux パネルの「設定」で設定画面を開く。 */
async function openSettings(p: Page = page) {
  await p.locator("#tmux-btn").click();
  await p.locator('#tmuxpanel button[title^="Settings"]').click();
  await p.locator("#settings").waitFor({ state: "visible" });
}

function paneText(): string {
  return tmux("capture-pane", "-p", "-J", "-t", SESSION);
}

beforeAll(async () => {
  if (!existsSync(BINARY)) throw new Error(`${BINARY} がありません。先に make してください`);
  tmux("-f", "/dev/null", "new-session", "-d", "-s", SESSION, "-x", "100", "-y", "30");
  const port = await freePort();
  const lanPort = await freePort();
  base = `http://127.0.0.1:${port}`;
  lanBase = `https://127.0.0.1:${lanPort}`;
  server = spawn(
    BINARY,
    ["-listen", `127.0.0.1:${port}`, "-lan", `127.0.0.1:${lanPort}`, "-session", SESSION, "-config", configPath, "-upload-dir", uploadDir],
    { env, stdio: "ignore" },
  );
  await waitUntil("サーバーが立ち上がる", async () => fetch(`${base}/`, { redirect: "manual" }).then((r) => r.status === 401, () => false));

  browser = await chromium.launch({ executablePath: CHROMIUM, headless: true, env: { ...process.env, XDG_DATA_HOME: browserData } });
  const context = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 } });
  await context.addInitScript(() => {
    const w = window as unknown as { __sent: string[]; __sockets: WebSocket[] };
    w.__sent = [];
    w.__sockets = [];
    const Orig = WebSocket;
    window.WebSocket = class extends Orig {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        w.__sockets.push(this);
      }
    } as typeof WebSocket;
    const decoder = new TextDecoder();
    const orig = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data !== "string") w.__sent.push(decoder.decode(data as Uint8Array));
      return orig.call(this, data);
    };
  });
  page = await context.newPage();
  await login(page);
}, 30_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
  try {
    tmux("kill-server");
  } catch {
    // もう止まっている
  }
  rmSync(dir, { recursive: true, force: true });
  rmSync(tmuxDir, { recursive: true, force: true });
});

/** tmux を決まった状態に戻す：ウィンドウとペインを1つずつにし、コピーモードを抜け、入力行と履歴を消す。 */
function resetTmux() {
  tmux("kill-window", "-a", "-t", `${SESSION}:0`);
  tmux("kill-pane", "-a", "-t", `${SESSION}:0`);
  if (tmux("display-message", "-p", "-t", SESSION, "#{pane_in_mode}") === "1") tmux("send-keys", "-t", SESSION, "-X", "cancel");
  tmux("send-keys", "-t", SESSION, "C-c");
  tmux("send-keys", "-t", SESSION, "clear", "Enter");
  tmux("clear-history", "-t", SESSION);
}

beforeEach(async () => {
  resetTmux();
  rmSync(configPath, { force: true });
  await openPage();
  await clearSent();
});

/**
 * 文字とアイコン（U+F418）、次の行にキリル文字（Ж。1文字ずつ別の span になる）を出し、それぞれ実際にどのフォントで描いたかをブラウザに訊く。
 * ページを読み込み直したあとも使える（printf の出力は tmux に残る）。終わったら cdp.detach() する。
 */
async function fontProbe() {
  tmux("send-keys", "-t", SESSION, "printf 'WWW \\357\\220\\230 X\\n\\320\\226\\320\\226\\320\\226\\n'", "Enter");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const usedFont = async (what: "text" | "icon" | "cyrillic"): Promise<string> => {
    let found = "";
    await waitUntil(`${what} のフォントがわかる`, async () => {
      const marked = await page.evaluate((what) => {
        document.querySelectorAll("[data-probe]").forEach((e) => e.removeAttribute("data-probe"));
        const want = { text: "WWW", icon: "\uf418", cyrillic: "\u0416" }[what];
        const walker = document.createTreeWalker(document.getElementById("term")!, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const text = n.textContent ?? "";
          if (text.includes(want) && !text.includes("printf")) {
            n.parentElement!.setAttribute("data-probe", "");
            return true;
          }
        }
        return false;
      }, what);
      if (!marked || !(await page.evaluate(() => document.fonts.ready.then(() => true)))) return false;
      const { root } = await cdp.send("DOM.getDocument");
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "[data-probe]" });
      if (!nodeId) return false;
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
      found = fonts.map((f) => f.familyName).join(",");
      return found !== "";
    });
    return found;
  };
  return { usedFont, cdp };
}

describe("キーバー", () => {
  it("既定の並びと英語の表示", async () => {
    const labels = await page.$$eval("#keybar button", (bs) => bs.map((b) => b.textContent || `[${b.getAttribute("aria-label")}]`));
    expect(labels).toEqual([
      "Esc", "Tab", "Ctrl", "Alt", "Shift", "[Left]", "[Down]", "[Up]", "[Right]", "[Enter]",
      "^C", "^D", "Home", "End", "PgUp", "PgDn", "|", "~", "/", "-", "`",
    ]);
    expect(await page.getAttribute("#line", "placeholder")).toBe("Send with Ctrl+Enter or the send button");
    expect(await page.getAttribute("#send", "aria-label")).toBe("Send (Ctrl+Enter)");
  });

  it("押したキーの信号を送る", async () => {
    for (const label of ["Esc", "^C", "Enter", "Left", "PgUp", "|"]) await key(label).click();
    // tmux はカーソルキーをアプリ用の形（ESC O …）にするよう求めてくる
    expect(await sent()).toEqual(["\x1b", "\x03", "\r", "\x1bOD", "\x1b[5~", "|"]);
  });

  it("修飾キー：1回押すと次のキーにだけ効き、すばやく2回で固定、固定中に押すと解除", async () => {
    await key("Ctrl").click();
    expect(await key("Ctrl").getAttribute("data-state")).toBe("once");
    await key("End").click();
    await key("End").click();
    expect(await sent()).toEqual(["\x1b[1;5F", "\x1bOF"]);
    expect(await key("Ctrl").getAttribute("data-state")).toBe("off");

    // 2回の click() に分けると、混んだ PC では間が 350ms を超えて固定にならないので、dblclick() で続けて押す。
    await key("Alt").dblclick();
    expect(await key("Alt").getAttribute("data-state")).toBe("lock");
    await clearSent();
    await key("Home").click();
    await key("Home").click();
    expect(await sent()).toEqual(["\x1b[1;3H", "\x1b[1;3H"]);
    await key("Alt").click();
    expect(await key("Alt").getAttribute("data-state")).toBe("off");

    // 画面の修飾キーは、物理キーボードの特殊キーにも効き、そこで使い切る
    await key("Ctrl").click();
    await page.mouse.click(200, 150);
    await clearSent();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.type("c");
    expect(await sent()).toEqual(["\x1b[1;5A", "c"]);
    expect(await key("Ctrl").getAttribute("data-state")).toBe("off");

    await key("Shift").click();
    await page.waitForTimeout(500);
    await key("Shift").click();
    expect(await key("Shift").getAttribute("data-state")).toBe("off");
  });
});

/** 印の文字を打ち、それが出ている端末の行の位置を返す。 */
async function markerRow(marker: string) {
  tmux("send-keys", "-t", SESSION, "clear", "Enter");
  tmux("send-keys", "-t", SESSION, `echo ${marker}`, "Enter");
  const row = page.locator(".term-row", { hasText: `echo ${marker}` }).first();
  await row.waitFor();
  return (await row.boundingBox())!;
}

describe("入力", () => {
  it("入力欄にフォーカスがあっても、マウスでなぞると端末の文字を選べる", async () => {
    const box = await markerRow("MOUSESELECT");
    await page.locator("#line").focus();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, y, { steps: 8 });
    await page.mouse.up();
    expect(await page.evaluate(() => getSelection()!.toString())).toContain("echo MOUSE");
    expect(await page.evaluate(() => document.activeElement?.id)).not.toBe("line");
    await page.evaluate(() => getSelection()!.removeAllRanges());
  });

  it("テキストボックスは Enter で改行、Ctrl+Enter で送る", async () => {
    await page.locator("#line").click();
    await page.keyboard.type("echo one");
    await page.keyboard.press("Enter");
    expect(await page.inputValue("#line")).toBe("echo one\n");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Control+Enter");
    expect(await sent()).toEqual(["echo one", "\r"]);
    expect(await page.inputValue("#line")).toBe("");
    await waitUntil("one が出る", () => paneText().includes("\none\n"));
  });

  it("つながっていないときに送っても、文章を消さずに知らせる", async () => {
    await page.locator("#line").fill("keep me");
    await page.evaluate(() => (window as unknown as { __sockets: WebSocket[] }).__sockets.at(-1)!.close());
    await page.locator("#send").click();
    expect(await page.inputValue("#line")).toBe("keep me");
    expect(await page.locator("#toast").textContent()).toContain("Not connected");
    expect(await sent()).toEqual([]);
    // つなぎ直したら送れる
    await waitUntil("つなぎ直す", async () => page.locator("#status").isHidden());
    await page.locator("#send").click();
    expect(await sent()).toEqual(["keep me", "\r"]);
  });

  it("送信ボタンで送り、空のときの Backspace は端末の文字を消す", async () => {
    await page.locator("#line").fill("echo two");
    await page.locator("#send").click();
    await page.locator("#line").click();
    await page.keyboard.press("Backspace");
    expect(await sent()).toEqual(["echo two", "\r", "\x7f"]);
  });

  it("送信ボタンは、文字か添付があるときだけ出す。空の Ctrl+Enter は Enter だけを送る", async () => {
    const send = page.locator("#send");
    const lineWidth = async () => (await page.locator("#line").boundingBox())!.width;
    // 空で添付もないときは出さず、テキストボックスがその分（ボタンの幅と間の 4px）伸びる
    expect(await send.isHidden()).toBe(true);
    const wide = await lineWidth();

    await page.locator("#line").click();
    await page.keyboard.type("a");
    expect(await send.isVisible()).toBe(true);
    const sendWidth = (await send.boundingBox())!.width;
    expect(wide - (await lineWidth())).toBeCloseTo(sendWidth + 4, 0);
    await page.keyboard.press("Backspace");
    expect(await send.isHidden()).toBe(true);
    expect(await lineWidth()).toBeCloseTo(wide, 0);

    // 文字が空でも画像を添付すると出て、× で外すと消える
    await page.locator("#upload-input").setInputFiles({ name: "only.png", mimeType: "image/png", buffer: Buffer.from("89504e470d0a1a0a", "hex") });
    await waitUntil("送信ボタンが出る", () => send.isVisible());
    await page.locator(".att-remove").click();
    expect(await send.isHidden()).toBe(true);

    // 送って空になると消える
    await page.locator("#line").fill("echo three");
    expect(await send.isVisible()).toBe(true);
    await send.click();
    expect(await page.inputValue("#line")).toBe("");
    expect(await send.isHidden()).toBe(true);

    // 空のままの Ctrl+Enter と、キーバーの Ctrl → Enter は Enter だけを送る
    await clearSent();
    await page.locator("#line").click();
    await page.keyboard.press("Control+Enter");
    expect(await sent()).toEqual(["\r"]);
    await key("Ctrl").click();
    await page.locator("#line").focus();
    await page.keyboard.press("Enter");
    expect(await sent()).toEqual(["\r", "\r"]);
    expect(await page.inputValue("#line")).toBe("");
    expect(await send.isHidden()).toBe(true);
  });

  it("端末をタップすれば直接入力。Tab はテキストボックスの書きかけを送らない", async () => {
    await page.locator("#line").fill("LEFTOVER");
    await page.mouse.click(200, 150);
    await page.keyboard.type("ab");
    await key("Tab").click();
    expect((await sent()).join("")).toBe("ab\t");
    expect(await page.inputValue("#line")).toBe("LEFTOVER");

    // テキストボックスに戻ってからの Tab は、書きかけを先に送る
    await page.locator("#line").click();
    await clearSent();
    await key("Tab").click();
    await waitUntil("送る", async () => (await sent()).length === 2);
    expect(await sent()).toEqual(["LEFTOVER", "\t"]);
  });
});

describe("tmux のタブとパネル", () => {
  it("＋で増やし、タブで切り替え、今のタブを押して名前を変え、× を2回で閉じる", async () => {
    await page.locator("#new-window").click();
    await waitUntil("2つ目のタブ", async () => (await page.locator(".tmux-tab").count()) === 2);
    expect(tmux("display-message", "-p", "-t", SESSION, "#{window_index}")).toBe("1");

    await page.locator(".tmux-tab").nth(0).locator(".tmux-tab-name").click();
    await waitUntil("0 に戻る", () => tmux("display-message", "-p", "-t", SESSION, "#{window_index}") === "0");

    await page.locator(".tmux-tab.active .tmux-tab-name").click();
    await page.locator(".tmux-tab-input").fill("work");
    await page.keyboard.press("Enter");
    await waitUntil("名前が変わる", () => tmux("display-message", "-p", "-t", `${SESSION}:0`, "#{window_name}") === "work");
    await waitUntil("タブに出る", async () => (await page.locator(".tmux-tab.active").textContent())?.includes("0:work") ?? false);

    const close = page.locator(".tmux-tab").nth(1).locator(".tmux-tab-close");
    await close.click();
    expect(await close.textContent()).toBe("Close?");
    expect(tmux("list-windows", "-t", SESSION).split("\n")).toHaveLength(2);
    await close.click();
    await waitUntil("1つになる", () => tmux("list-windows", "-t", SESSION).split("\n").length === 1);
  });

  it("palmterm の外で作ったウィンドウや付けた名前も、出力をきっかけにタブに映る", async () => {
    tmux("new-window", "-t", SESSION, "-n", "outside");
    await waitUntil("タブに映る", async () => (await page.locator(".tmux-tab").allTextContents()).some((t) => t.includes("1:outside")));
  });

  it("パネルで分割し、端末をタップしたペインに移り、設定画面で文字サイズを変える", async () => {
    await page.locator("#tmux-btn").click();
    expect(await page.locator("#tmuxpanel").isVisible()).toBe(true);
    await page.locator('#tmuxpanel button[title="Split side by side"]').click();
    expect(await page.locator("#tmuxpanel").isHidden()).toBe(true);
    await waitUntil("2つのペイン", () => tmux("display-message", "-p", "-t", SESSION, "#{window_panes}") === "2");
    await waitUntil("タブにペインの数", async () => (await page.locator(".tmux-tab-panes").count()) === 1);

    const leftPane = tmux("display-message", "-p", "-t", `${SESSION}:.0`, "#{pane_id}");
    await page.mouse.click(30, 100);
    await waitUntil("左のペインに移る", () => tmux("display-message", "-p", "-t", SESSION, "#{pane_id}") === leftPane);
    const box = await page.locator("#term").boundingBox();
    await page.mouse.click(box!.x + box!.width - 30, 100);
    await waitUntil("右のペインに移る", () => tmux("display-message", "-p", "-t", SESSION, "#{pane_id}") !== leftPane);

    await openSettings();
    const size = page.locator(".settings-size");
    const before = Number.parseInt((await size.textContent()) ?? "");
    const cellWidth = async () => (await page.locator(".term-row").first().evaluate((r) => getComputedStyle(r).fontSize));
    expect(await cellWidth()).toBe(`${before}px`);
    await page.locator('#settings button[title="Larger text"]').click();
    expect(await size.textContent()).toBe(`${before + 1}px`);
    expect(await page.locator("#settings").isVisible()).toBe(true); // 文字サイズでは閉じない
    await page.locator("#settings-close").click();
    await waitUntil("端末の文字が大きくなる", async () => (await cellWidth()) === `${before + 1}px`);
    await openSettings();
    await page.locator('#settings button[title="Smaller text"]').click();
    await page.locator("#settings-close").click();
    await waitUntil("端末の文字が元に戻る", async () => (await cellWidth()) === `${before}px`);

    tmux("kill-pane", "-t", SESSION);
  });
  it("tmux パネルに残るのは分割・ペイン・コピーモード・Ctrl+B・設定だけ。「設定」で設定画面が出て、文字サイズ・フォント・テーマ・言語・キーバー・通知・ログイン中の端末・版が並ぶ。一覧を開いて閉じると設定画面に戻り、設定画面を閉じると端末に戻る", async () => {
    await page.locator("#tmux-btn").click();
    const rows = page.locator("#tmuxpanel .tmux-row");
    expect(await rows.locator(".tmux-label").allTextContents()).toEqual(["Split", "Pane", "Other"]);
    expect(await rows.nth(2).locator("button").allTextContents()).toEqual(["Copy mode", "Ctrl+B", "Settings"]);
    for (const gone of ["Theme", "Key bar", "Devices", "Fonts", "Larger text", "Version"]) {
      expect(await page.locator("#tmuxpanel").textContent()).not.toContain(gone);
    }
    await page.locator('#tmuxpanel button[title^="Settings"]').click();
    expect(await page.locator("#tmuxpanel").isHidden()).toBe(true);
    await page.locator("#settings").waitFor({ state: "visible" });
    const labels = await page.locator("#settings .settings-label").allTextContents();
    expect(labels.slice(0, 7)).toEqual(["Text", "Fonts", "Theme", "Language", "Key bar", "Notifications", "Devices"]);
    // 版（サーバーはいつも版を返す。make の外で作れば dev）
    expect(labels.slice(7)).toEqual(["Version"]);
    expect(await page.locator("#settings .settings-version").textContent()).toMatch(/^palmterm \S+/);

    // 上に重なって見えているもの（端末の画面の真ん中）
    const topAt = () =>
      page.evaluate(() => {
        const box = document.getElementById("term")!.getBoundingClientRect();
        const el = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return el?.closest("#settings, #fonts, #themes, #devices, #term")?.id ?? "";
      });
    expect(await topAt()).toBe("settings");

    await page.locator("#settings .settings-fonts").click();
    await page.locator("#fonts").waitFor({ state: "visible" });
    expect(await topAt()).toBe("fonts");
    await page.locator("#fonts-close").click();
    expect(await page.locator("#fonts").isHidden()).toBe(true);
    expect(await page.locator("#settings").isVisible()).toBe(true);
    expect(await topAt()).toBe("settings");

    // テーマの行は横並びのボタンの代わりに「一覧」で、押すとテーマの一覧が設定画面に代わって出る
    expect(await page.locator("#settings .settings-row", { hasText: "Theme" }).locator("button").allTextContents()).toEqual(["List"]);
    await page.locator("#settings .settings-themes").click();
    await page.locator("#themes").waitFor({ state: "visible" });
    expect(await topAt()).toBe("themes");
    await page.locator("#themes-close").click();
    expect(await page.locator("#themes").isHidden()).toBe(true);
    expect(await page.locator("#settings").isVisible()).toBe(true);
    expect(await topAt()).toBe("settings");

    await page.locator("#settings .settings-devices").click();
    await page.locator("#devices").waitFor({ state: "visible" });
    expect(await topAt()).toBe("devices");
    await page.locator("#devices-close").click();
    expect(await page.locator("#devices").isHidden()).toBe(true);
    expect(await page.locator("#settings").isVisible()).toBe(true);
    expect(await topAt()).toBe("settings");

    await page.locator("#settings-close").click();
    expect(await page.locator("#settings").isHidden()).toBe(true);
    expect(await topAt()).toBe("term");
  });

  it("設定画面でキーバーのスイッチを切ると端末が広がり、読み込み直しても隠れたまま。別のブラウザでは出たまま。もう一度押すと出る", async () => {
    const termHeight = async () => (await page.locator("#term").boundingBox())!.height;
    const shownHeight = await termHeight();
    const keyrowHeight = (await page.locator("#keyrow").boundingBox())!.height;

    await openSettings();
    const sw = page.locator('#settings button.settings-keybar[role="switch"]');
    expect(await sw.getAttribute("aria-checked")).toBe("true");
    await sw.click();
    expect(await page.locator("#keybar").isHidden()).toBe(true);
    expect(await sw.getAttribute("aria-checked")).toBe("false");
    await page.locator("#settings-close").click();
    // タブ、tmux ボタン（タブバーの右端に移る）、入力バーは残る
    expect(await page.locator("#tabs").isVisible()).toBe(true);
    expect(await page.locator("#tabbar #tmux-btn").isVisible()).toBe(true);
    expect(await page.locator("#inputbar").isVisible()).toBe(true);
    // 端末はキーの段の分だけ広がる（タブバーは下の余白 4px を持つ）
    await waitUntil("端末が広がる", async () => Math.abs((await termHeight()) - (shownHeight + keyrowHeight - 4)) < 1);

    await openPage();
    expect(await page.locator("#keybar").isHidden()).toBe(true);
    expect(await page.locator("#tabbar #tmux-btn").isVisible()).toBe(true);

    const other = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 } });
    try {
      const otherPage = await other.newPage();
      await login(otherPage);
      await otherPage.waitForFunction(() => document.querySelector("#keybar button") !== null);
      expect(await otherPage.locator("#keybar").isVisible()).toBe(true);
    } finally {
      await other.close();
    }

    await openSettings();
    expect(await sw.getAttribute("aria-checked")).toBe("false");
    await sw.click();
    expect(await sw.getAttribute("aria-checked")).toBe("true");
    await page.locator("#settings-close").click();
    expect(await page.locator("#keybar").isVisible()).toBe(true);
    expect(await page.locator("#keyrow #tmux-btn").isVisible()).toBe(true);
    await waitUntil("端末が元の高さに戻る", async () => Math.abs((await termHeight()) - shownHeight) < 1);
  });
});

describe("設定ファイル", () => {
  it("日本語と独自のキー。書き間違えたキーは飛ばして知らせる", async () => {
    writeFileSync(
      configPath,
      `language = "ja"
[[keys]]
key = "shift+tab"
label = "S-Tab"
[[keys]]
key = "nope+x"
[[keys]]
text = ":wq"
`,
    );
    await openPage();
    const labels = await page.$$eval("#keybar button", (bs) => bs.map((b) => b.textContent));
    expect(labels).toEqual(["S-Tab", ":wq"]);
    expect(await page.getAttribute("#line", "placeholder")).toBe("Ctrl+Enter または送信ボタンで送信");
    expect(await page.locator("#toast").textContent()).toContain("キー 2 番目");
    await clearSent();
    await key("S-Tab").click();
    expect(await sent()).toEqual(["\x1b[Z"]);
  });

  it("[theme] の name でテーマを選ぶと端末とボタンの色が変わる。[themes.名前] の自分のテーマは base に書いた色だけ重ね、書き間違いは知らせてその所だけ base に戻す。[theme] に色を書くと書き間違い", async () => {
    const colors = () =>
      page.evaluate(() => {
        const term = getComputedStyle(document.getElementById("term")!);
        const key = getComputedStyle(document.querySelector("#keybar button")!);
        return {
          termBg: term.backgroundColor,
          termFg: term.getPropertyValue("--term-fg").trim(),
          red: term.getPropertyValue("--term-color-1").trim(),
          blue: term.getPropertyValue("--term-color-4").trim(),
          keyBg: key.backgroundColor,
          tmuxBtn: getComputedStyle(document.getElementById("tmux-btn")!).color,
        };
      });
    const toastText = async () => (await page.locator("#toast").textContent()) ?? "";
    const before = await colors();
    expect(before.termBg).toBe("rgb(30, 30, 30)");

    writeFileSync(configPath, `[theme]\nname = "light"\n`);
    await openPage();
    const light = await colors();
    expect(light.termBg).toBe("rgb(255, 255, 255)");
    expect(light.keyBg).not.toBe(before.keyBg);
    expect(light.red).toBe("#cf222e");

    // Rosé Pine と Catppuccin も name で選べる（Dawn と Latte は明るいテーマ）
    for (const [name, bg, fg, red] of [
      ["rose-pine", "rgb(25, 23, 36)", "#e0def4", "#eb6f92"],
      ["rose-pine-moon", "rgb(35, 33, 54)", "#e0def4", "#eb6f92"],
      ["rose-pine-dawn", "rgb(250, 244, 237)", "#575279", "#b4637a"],
      ["catppuccin-latte", "rgb(239, 241, 245)", "#4c4f69", "#d20f39"],
      ["catppuccin-frappe", "rgb(48, 52, 70)", "#c6d0f5", "#e78284"],
      ["catppuccin-macchiato", "rgb(36, 39, 58)", "#cad3f5", "#ed8796"],
      ["catppuccin-mocha", "rgb(30, 30, 46)", "#cdd6f4", "#f38ba8"],
    ]) {
      writeFileSync(configPath, `[theme]\nname = "${name}"\n`);
      await openPage();
      const c = await colors();
      expect([name, c.termBg, c.termFg, c.red]).toEqual([name, bg, fg, red]);
      expect(c.keyBg).not.toBe(before.keyBg);
      expect(await page.locator("#toast").isVisible()).toBe(false);
    }

    // 自分のテーマ：Solarized 暗の色のまま、強調の色だけが #ff5f87
    writeFileSync(configPath, `[theme]\nname = "solarized-dark"\n`);
    await openPage();
    const solarized = await colors();
    writeFileSync(configPath, `[theme]\nname = "my-dark"\n\n[themes.my-dark]\nbase = "solarized-dark"\naccent = "#ff5f87"\n`);
    await openPage();
    expect(await colors()).toEqual({ ...solarized, tmuxBtn: "rgb(255, 95, 135)" });
    expect(solarized.tmuxBtn).not.toBe("rgb(255, 95, 135)");
    expect(await page.locator("#toast").isVisible()).toBe(false);

    // base を書かなければ既定のテーマをもとにする
    writeFileSync(configPath, `[theme]\nname = "my-dark"\n\n[themes.my-dark]\naccent = "#ff5f87"\n`);
    await openPage();
    expect(await colors()).toEqual({ ...before, tmuxBtn: "rgb(255, 95, 135)" });

    // 書き間違えた色はその色だけ base の色に戻し、知らない項目・知らない base・組み込みと同じ名前は知らせる（選んでいないテーマのものも）
    writeFileSync(
      configPath,
      `[theme]\nname = "mine"\n\n[themes.mine]\nbase = "light"\nbackground = "#fafafa"\naccent = "#0969da"\nblue = "#0000ff"\nred = "#12345"\nglow = true\n\n` +
        `[themes.other]\nbase = "dracula"\n\n[themes.light]\naccent = "#ff0000"\n`,
    );
    await openPage();
    const custom = await colors();
    expect(custom.termBg).toBe("rgb(250, 250, 250)");
    expect(custom.tmuxBtn).toBe("rgb(9, 105, 218)");
    expect(custom.blue).toBe("#0000ff");
    expect(custom.red).toBe("#cf222e"); // 書き間違えた色は light の色のまま
    expect(custom.termFg).toBe(light.termFg); // 書いていない色もそのまま
    expect(custom.keyBg).toBe(light.keyBg);
    const problems = await toastText();
    expect(problems).toContain("[themes.mine] red");
    expect(problems).toContain("[themes.mine]: unknown key: glow");
    expect(problems).toContain("[themes.other] base: unknown theme: dracula");
    expect(problems).toContain("[themes.light]: a built-in theme has this name");
    expect(problems).not.toContain("has a mistake");

    // [theme] に name 以外を書くと設定ファイルの書き間違いとして知らせ、既定の設定を使う
    writeFileSync(configPath, `language = "ja"\n[theme]\nname = "light"\naccent = "#ff5f87"\n`);
    await openPage();
    expect(await colors()).toEqual(before);
    expect(await toastText()).toContain("theme.accent");
    expect(await toastText()).toContain("[themes.NAME]");
    expect(await page.getAttribute("#line", "placeholder")).toBe("Send with Ctrl+Enter or the send button"); // 言語も既定（英語）

    rmSync(configPath, { force: true });
    await openPage();
    expect(await colors()).toEqual(before);
  });

  it("[font] の family・file のフォントを PC から配って端末の文字に使う。PC に無ければスマホのもの、それも無ければ JetBrains Mono。アイコンは変わらない", async () => {
    const { usedFont, cdp } = await fontProbe();
    const icon = await usedFont("icon");
    expect(await usedFont("text")).toBe("JetBrains Mono");

    // PC に入っているフォントの名前。スマホ（ブラウザ）には無いので、PC から配ったものを使う。
    writeFileSync(configPath, `[font]\nfamily = "Palmterm Probe"\n`);
    await openPage();
    expect(await usedFont("text")).toBe("Palmterm Probe");
    expect(await usedFont("icon")).toBe(icon);

    // PC に無くスマホにある名前なら、スマホのものを使う。
    writeFileSync(configPath, `[font]\nfamily = "Palmterm Local"\n`);
    await openPage();
    expect(await usedFont("text")).toBe("Palmterm Local");
    expect(await usedFont("icon")).toBe(icon);

    // どちらにも無ければ JetBrains Mono。
    writeFileSync(configPath, `[font]\nfamily = "Palmterm Nowhere"\n`);
    await openPage();
    expect(await usedFont("text")).toBe("JetBrains Mono");

    // file は設定ファイルのあるフォルダから数える。
    writeFileSync(configPath, `[font]\nfile = "myfonts/files.ttf"\n`);
    await openPage();
    expect(await usedFont("text")).toBe("Palmterm Files");
    expect(await usedFont("icon")).toBe(icon);
    // ログインしていないブラウザには配らない。
    const res = await fetch(`${base}/api/font`, { redirect: "manual" });
    expect(res.status).not.toBe(200);

    // 使えないファイルは知らせて、JetBrains Mono に戻す。
    writeFileSync(configPath, `[font]\nfile = "myfonts/missing.ttf"\n`);
    await openPage();
    expect(await page.locator("#toast").textContent()).toContain("[font]");
    expect(await usedFont("text")).toBe("JetBrains Mono");
    await cdp.detach();
  });
  it("[font] の stack（版 2）は並びの先頭から順に、その文字を持つフォントで描く。ファイル・PC のフォント・スマホのフォント・JetBrains Mono を並べられ、無いファイルは知らせて飛ばす。配るのは並びのファイルだけ。一覧の「使う」は並びをそのフォント1つにする", async () => {
    const { usedFont, cdp } = await fontProbe();
    const icon = await usedFont("icon");

    // 英字はファイルのフォント（キリル文字を持たない）、キリル文字は PC のフォント（英字を持たない）で描く。アイコンは今までどおり
    writeFileSync(configPath, `version = 2\n[font]\nstack = ["myfonts/files.ttf", "Palmterm Cyril", "JetBrains Mono"]\n`);
    await openPage();
    expect(await usedFont("text")).toBe("Palmterm Files");
    expect(await usedFont("cyrillic")).toBe("Palmterm Cyril");
    expect(await usedFont("icon")).toBe(icon);
    // 配るのは並びにある2つのファイルだけ。ログインしていなければ配らない
    expect(await page.evaluate(() => Promise.all(["/api/font?i=0", "/api/font?i=1", "/api/font?i=2", "/api/font?i=../config.toml"].map(async (u) => (await fetch(u)).status)))).toEqual([200, 200, 404, 404]);
    for (const u of ["/api/font?i=0", "/api/font?i=1"]) expect((await fetch(`${base}${u}`, { redirect: "manual" })).status).not.toBe(200);

    // 並びを入れ替えると、先にあるものが勝つ。PC に無い名前はスマホのもの。無いファイルは知らせて飛ばす
    writeFileSync(configPath, `version = 2\n[font]\nstack = ["myfonts/missing.woff2", "Palmterm Local", "Palmterm Cyril", "myfonts/files.ttf"]\n`);
    await openPage();
    await waitUntil("無いファイルを知らせる", async () => ((await page.locator("#toast").textContent()) ?? "").includes("missing.woff2"));
    expect(await page.locator("#toast").textContent()).toContain("[font] stack");
    expect(await usedFont("text")).toBe("Palmterm Local");
    expect(await usedFont("cyrillic")).toBe("Palmterm Cyril");

    // stack と family を一緒に書くと書き間違いとして知らせ、既定の JetBrains Mono で描く
    writeFileSync(configPath, `version = 2\n[font]\nstack = ["Palmterm Cyril"]\nfamily = "Palmterm Probe"\n`);
    await openPage();
    await waitUntil("書き間違いを知らせる", async () => ((await page.locator("#toast").textContent()) ?? "").includes("stack cannot be used together"));
    expect(await usedFont("text")).toBe("JetBrains Mono");

    // 版 1 の書き方も今までどおり
    writeFileSync(configPath, `version = 1\n[font]\nfile = "myfonts/files.ttf"\n`);
    await openPage();
    expect(await usedFont("text")).toBe("Palmterm Files");

    // 一覧の「使う」は、stack をそのフォント1つに書き換える。「既定のフォント」は stack の行を消す
    mkdirSync(join(dir, "fonts"), { recursive: true });
    writeFileSync(join(dir, "fonts", "Picked.ttf"), testFont("Palmterm Picks"));
    const mine = `version = 2\n\n[font]\n# order\nstack = ["Palmterm Cyril", "JetBrains Mono"] # mine\n`;
    writeFileSync(configPath, mine);
    await openPage();
    await openSettings();
    await page.locator("#settings .settings-fonts").click();
    const row = page.locator(".font-file", { hasText: "Picked.ttf" });
    await waitUntil("一覧に出る", async () => (await row.count()) === 1);
    expect(await page.locator(".font-default .font-name").textContent()).not.toContain("in use");
    await row.locator(".font-use").click();
    await waitUntil("使用中になる", async () => ((await row.locator(".font-name").textContent()) ?? "").includes("in use"));
    expect(readFileSync(configPath, "utf8")).toBe(mine.replace(`["Palmterm Cyril", "JetBrains Mono"]`, `["fonts/Picked.ttf"]`));
    expect(await usedFont("text")).toBe("Palmterm Picks");
    expect(await usedFont("cyrillic")).not.toBe("Palmterm Cyril");
    await page.locator(".font-default .font-use").click();
    await waitUntil("既定に戻る", async () => ((await page.locator(".font-default .font-name").textContent()) ?? "").includes("in use"));
    expect(readFileSync(configPath, "utf8")).toBe(`version = 2\n\n[font]\n# order\n`);
    expect(await usedFont("text")).toBe("JetBrains Mono");
    rmSync(join(dir, "fonts", "Picked.ttf"));
    await cdp.detach();
  });

  it("フォントの一覧に組み込み・足したフォント・PC のフォントが出どころの印付きで並び、PC のフォントは名前ごとに1行で名前で絞り込める。「使う」で読み込み直さずに変わり、stack がそのフォント1つになる。一覧と配るのはログインした端末だけで、パスは出さない", async () => {
    rmSync(join(dir, "fonts"), { recursive: true, force: true });
    mkdirSync(join(dir, "fonts"), { recursive: true });
    writeFileSync(join(dir, "fonts", "Mine.ttf"), testFont("Palmterm Mines"));
    // PC に同じ名前のファイルが2つあっても1行（太さ違いのつもり）
    writeFileSync(join(dir, "data", "fonts", "PalmtermProbe-Copy.ttf"), testFont("Palmterm Probe"));
    writeFileSync(configPath, `[font]\nfamily = "Palmterm Local"\n`);
    await openPage();
    const { usedFont, cdp } = await fontProbe();
    expect(await usedFont("text")).toBe("Palmterm Local");
    await page.evaluate(() => ((window as unknown as { notReloaded: boolean }).notReloaded = true));

    await openSettings();
    await page.locator("#settings .settings-fonts").click();
    const probe = page.locator(".font-system", { hasText: "Palmterm Probe" });
    await waitUntil("PC のフォントが出る", async () => (await probe.count()) > 0);
    expect(await probe.count()).toBe(1);
    expect(await probe.locator(".font-source").textContent()).toBe("PC");
    expect(await page.locator(".font-builtin .font-name").textContent()).toBe("JetBrains Mono");
    expect(await page.locator(".font-builtin .font-source").textContent()).toBe("Built-in");
    expect(await page.locator(".font-file", { hasText: "Mine.ttf" }).locator(".font-source").textContent()).toBe("Added");
    // 名前だけを出し、PC のファイルのパスは出さない
    const listText = (await page.locator("#font-list").textContent()) ?? "";
    expect(listText).not.toContain(join(dir, "data"));
    expect(listText).not.toContain("PalmtermProbe-Regular");
    const listed = await page.evaluate(() => fetch("/api/fonts").then((r) => r.text()));
    expect(listed).toContain('"Palmterm Probe"');
    expect(listed).not.toContain(join(dir, "data"));
    expect(listed).not.toContain("PalmtermProbe-Regular");
    expect((await fetch(`${base}/api/fonts`, { redirect: "manual" })).status).not.toBe(200);

    // 名前で絞り込む（大文字小文字は問わない）
    await page.locator("#fonts-filter").fill("PALMTERM");
    const visibleNames = () => page.locator("#font-list li:visible .font-name").allTextContents();
    expect((await visibleNames()).slice(1).every((n) => n.includes("Palmterm"))).toBe(true);
    expect(await visibleNames()).toContain("Palmterm Cyril");
    await page.locator("#fonts-filter").fill("probe");
    expect(await visibleNames()).toEqual(["Default font（in use）", "Palmterm Probe"]);

    // 「使う」で読み込み直さずに端末の文字が変わり、版 1 の family の行は stack になる
    await probe.locator(".font-use").click();
    await waitUntil("使用中になる", async () => ((await probe.locator(".font-name").textContent()) ?? "").includes("in use"));
    expect(readFileSync(configPath, "utf8")).toBe(`[font]\nstack = ["Palmterm Probe"]\n`);
    expect(await usedFont("text")).toBe("Palmterm Probe");
    expect(await page.evaluate(() => (window as unknown as { notReloaded?: boolean }).notReloaded)).toBe(true);
    // 配ったのは PC のそのファイルで、ログインしていなければ配らない
    expect(await page.evaluate(() => fetch("/api/font?i=0").then((r) => r.status))).toBe(200);
    expect((await fetch(`${base}/api/font?i=0`, { redirect: "manual" })).status).not.toBe(200);

    // 組み込みの JetBrains Mono も選べる（絞り込みは開き直しても残る）
    await page.locator("#fonts-filter").fill("jetbrains");
    await page.locator(".font-builtin .font-use").click();
    await waitUntil("使用中になる", async () => ((await page.locator(".font-builtin .font-name").textContent()) ?? "").includes("in use"));
    expect(readFileSync(configPath, "utf8")).toBe(`[font]\nstack = ["JetBrains Mono"]\n`);
    expect(await usedFont("text")).toBe("JetBrains Mono");
    await page.locator("#fonts-filter").fill("");
    rmSync(join(dir, "data", "fonts", "PalmtermProbe-Copy.ttf"));
    rmSync(join(dir, "fonts"), { recursive: true, force: true });
    await cdp.detach();
  }, 30_000);

  it("フォントの一覧の上の「使う順」の欄に各行の「足す」で入れ、上下で順を変え、「外す」で抜ける。欄の項目にも出どころの印が付く。変えるたびに読み込み直さずに当て、stack を欄の順に書き換え、別の端末でも同じ順になる。空にすると stack の行を消して JetBrains Mono で描く", async () => {
    rmSync(join(dir, "fonts"), { recursive: true, force: true });
    mkdirSync(join(dir, "fonts"), { recursive: true });
    writeFileSync(join(dir, "fonts", "Picked.ttf"), testFont("Palmterm Picks"));
    // 手で書いた、スマホにだけあるフォントの名前（一覧には無い）
    writeFileSync(configPath, `version = 2\n[font]\nstack = ["Palmterm Local"] # mine\n`);
    await openPage();
    const { usedFont, cdp } = await fontProbe();
    expect(await usedFont("text")).toBe("Palmterm Local");
    await page.evaluate(() => ((window as unknown as { notReloaded: boolean }).notReloaded = true));

    await openSettings();
    await page.locator("#settings .settings-fonts").click();
    const items = page.locator("#font-stack-list .font-stack-item");
    const stackNames = (p: Page = page) => p.locator("#font-stack-list .font-stack-item .font-name").allTextContents();
    await waitUntil("使う順が出る", async () => (await items.count()) === 1);
    expect(await items.locator(".font-source").allTextContents()).toEqual(["Config"]);
    // 欄は一覧の上にある
    const [stackBox, listBox] = await Promise.all([page.locator("#font-stack").boundingBox(), page.locator("#font-list").boundingBox()]);
    expect(stackBox!.y).toBeLessThan(listBox!.y);

    // 「足す」で欄の最後に入る。欄にあるものには「足す」を出さない
    const cyril = page.locator(".font-system", { hasText: "Palmterm Cyril" });
    await cyril.locator(".font-add").click();
    await waitUntil("足す", async () => (await items.count()) === 2);
    expect(await cyril.locator(".font-add").count()).toBe(0);
    expect(readFileSync(configPath, "utf8")).toBe(`version = 2\n[font]\nstack = ["Palmterm Local", "Palmterm Cyril"] # mine\n`);
    expect(await usedFont("cyrillic")).toBe("Palmterm Cyril");
    const picked = page.locator(".font-file", { hasText: "Picked.ttf" });
    await picked.locator(".font-add").click();
    await waitUntil("足す", async () => (await items.count()) === 3);
    expect(await stackNames()).toEqual(["Palmterm Local", "Palmterm Cyril", "Picked.ttf"]);
    expect(await items.locator(".font-source").allTextContents()).toEqual(["Config", "PC", "Added"]);
    await page.locator(".font-builtin .font-add").click();
    await waitUntil("足す", async () => (await items.count()) === 4);
    expect(await items.nth(3).locator(".font-source").textContent()).toBe("Built-in");

    // 上下で順を変える。先頭の「↑」と最後の「↓」は押せない
    expect(await items.nth(0).locator(".font-up").isDisabled()).toBe(true);
    expect(await items.nth(3).locator(".font-down").isDisabled()).toBe(true);
    await items.nth(2).locator(".font-up").click();
    await waitUntil("上へ", async () => (await stackNames())[1] === "Picked.ttf");
    await items.nth(1).locator(".font-up").click();
    await waitUntil("上へ", async () => (await stackNames())[0] === "Picked.ttf");
    await items.nth(1).locator(".font-down").click();
    await waitUntil("下へ", async () => (await stackNames())[2] === "Palmterm Local");
    expect(await stackNames()).toEqual(["Picked.ttf", "Palmterm Cyril", "Palmterm Local", "JetBrains Mono"]);
    const ordered = `version = 2\n[font]\nstack = ["fonts/Picked.ttf", "Palmterm Cyril", "Palmterm Local", "JetBrains Mono"] # mine\n`;
    expect(readFileSync(configPath, "utf8")).toBe(ordered);
    // 読み込み直さずに当てる。英字は先頭の Picked、キリル文字は Picked に無いので次の Cyril
    expect(await usedFont("text")).toBe("Palmterm Picks");
    expect(await usedFont("cyrillic")).toBe("Palmterm Cyril");
    expect(await page.evaluate(() => (window as unknown as { notReloaded?: boolean }).notReloaded)).toBe(true);

    // 別の端末で読み込み直しても同じ順
    const other = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 } });
    try {
      const otherPage = await other.newPage();
      await login(otherPage);
      await otherPage.waitForFunction(() => document.querySelector(".term-row") !== null);
      expect(await otherPage.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--mono-font"))).toMatch(
        /palmterm font 1.*Palmterm Cyril.*Palmterm Local.*JetBrains Mono/,
      );
      await openSettings(otherPage);
      await otherPage.locator("#settings .settings-fonts").click();
      await waitUntil("使う順が出る", async () => (await otherPage.locator("#font-stack-list .font-stack-item").count()) === 4);
      expect(await stackNames(otherPage)).toEqual(["Picked.ttf", "Palmterm Cyril", "Palmterm Local", "JetBrains Mono"]);
    } finally {
      await other.close();
    }

    // 「外す」で抜ける。空にすると stack の行を消し、既定の JetBrains Mono で描く
    await items.nth(0).locator(".font-remove").click();
    await waitUntil("外す", async () => (await items.count()) === 3);
    expect(readFileSync(configPath, "utf8")).toBe(`version = 2\n[font]\nstack = ["Palmterm Cyril", "Palmterm Local", "JetBrains Mono"] # mine\n`);
    expect((await usedFont("text")).split(",")[0]).toBe("Palmterm Local"); // 空白はキリル文字のフォントも持つ
    for (let n = 2; n >= 0; n--) {
      await items.nth(0).locator(".font-remove").click();
      await waitUntil("外す", async () => (await items.count()) === n);
    }
    expect(await page.locator("#font-stack-list .font-stack-empty").isVisible()).toBe(true);
    expect(readFileSync(configPath, "utf8")).toBe(`version = 2\n[font]\n`);
    expect(await usedFont("text")).toBe("JetBrains Mono");
    expect(await usedFont("cyrillic")).not.toBe("Palmterm Cyril");
    expect(await page.locator(".font-default .font-name").textContent()).toContain("in use");
    expect(await page.evaluate(() => (window as unknown as { notReloaded?: boolean }).notReloaded)).toBe(true);
    rmSync(join(dir, "fonts"), { recursive: true, force: true });
    await cdp.detach();
  }, 30_000);

  it("設定画面の「フォント」から足したフォントは fonts/ に保存され、[font] の file で使え、一覧から2回押しで消せる。フォントでない・大きすぎるものは保存せず知らせる", async () => {
    const fontsDir = join(dir, "fonts");
    rmSync(fontsDir, { recursive: true, force: true });
    const openFonts = async () => {
      if (await page.locator("#settings").isHidden()) await openSettings();
      await page.locator("#settings .settings-fonts").click();
      await waitUntil("フォントの画面が出る", async () => (await page.locator("#fonts").isVisible()) && (await page.locator("#font-list li").count()) > 0 && !((await page.locator("#font-list").textContent()) ?? "").includes("Loading"));
    };
    await openFonts();
    expect(await page.locator(".fonts-empty").count()).toBe(1);
    expect(await page.locator("#fonts-hint").textContent()).toContain(fontsDir);

    // フォントを選ぶと保存され、一覧に設定ファイルに書く行が出る
    const added = testFont("Palmterm Added");
    await page.locator("#fonts-input").setInputFiles({ name: "Added Probe.ttf", mimeType: "font/ttf", buffer: added });
    const row = page.locator(".font-file", { hasText: "Added_Probe.ttf" });
    await waitUntil("一覧に出る", async () => (await row.count()) === 1);
    expect(await row.locator(".font-meta").textContent()).toContain('file = "fonts/Added_Probe.ttf"');
    expect(await page.locator("#toast").textContent()).toContain('file = "fonts/Added_Probe.ttf"');
    expect(readFileSync(join(fontsDir, "Added_Probe.ttf")).equals(added)).toBe(true);

    // フォントでないもの・大きすぎるものは保存せず知らせる。名前に ../ があっても fonts/ の外には書かない
    await page.locator("#fonts-input").setInputFiles({ name: "notes.ttf", mimeType: "font/ttf", buffer: Buffer.from("this is not a font") });
    await waitUntil("フォントでないと知らせる", async () => ((await page.locator("#toast").textContent()) ?? "").includes("not a font file"));
    const big = Buffer.concat([added, Buffer.alloc(33 << 20)]);
    await page.locator("#fonts-input").setInputFiles({ name: "big.ttf", mimeType: "font/ttf", buffer: big });
    await waitUntil("大きすぎると知らせる", async () => ((await page.locator("#toast").textContent()) ?? "").includes("too large"), 15_000);
    await page.locator("#fonts-input").setInputFiles({ name: "../escape.ttf", mimeType: "font/ttf", buffer: added });
    await waitUntil("保存の結果が出る", async () => ((await page.locator("#toast").textContent()) ?? "").includes("Saved"));
    expect(existsSync(join(dir, "escape.ttf"))).toBe(false);
    expect(existsSync(join(dir, "notes.ttf")) || existsSync(join(fontsDir, "notes.ttf")) || existsSync(join(fontsDir, "big.ttf"))).toBe(false);
    expect(readdirSync(fontsDir).sort()).toEqual(["Added_Probe.ttf", "escape.ttf"]);
    await page.locator("#fonts-close").click();

    // [font] の file = "fonts/…" で端末の文字に使える。一覧では使っているものに印が付く
    tmux("send-keys", "-t", SESSION, "clear", "Enter");
    writeFileSync(configPath, `[font]\nfile = "fonts/Added_Probe.ttf"\n`);
    await openPage();
    const { usedFont, cdp } = await fontProbe();
    expect(await usedFont("text")).toBe("Palmterm Added");
    await cdp.detach();
    await openFonts();
    expect(await page.locator(".font-file.in-use .font-name").textContent()).toBe("Added_Probe.ttf（in use）");

    // 削除は2回押し
    const del = page.locator(".font-file", { hasText: "escape.ttf" }).locator(".font-delete");
    await del.click();
    expect(await del.textContent()).toBe("Delete?");
    expect(existsSync(join(fontsDir, "escape.ttf"))).toBe(true);
    await del.click();
    await waitUntil("一覧から消える", async () => (await page.locator(".font-file").count()) === 1);
    expect(readdirSync(fontsDir)).toEqual(["Added_Probe.ttf"]);
  }, 30_000);

  it("設定画面でテーマと fonts/ のフォントを選ぶとすぐ画面に反映され、設定ファイルの [theme] の name と [font] の file だけが書き換わる。無ければ作る。別の端末で読み込み直しても同じ。読めない設定ファイルには書かず知らせる", async () => {
    mkdirSync(join(dir, "fonts"), { recursive: true });
    writeFileSync(join(dir, "fonts", "Chosen.ttf"), testFont("Palmterm Chose"));
    const termBg = (p: Page) => p.evaluate(() => getComputedStyle(document.getElementById("term")!).backgroundColor);
    const accent = (p: Page) => p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim());
    const chooseTheme = async (name: string) => {
      if (await page.locator("#settings").isHidden()) await openSettings();
      if (await page.locator("#themes").isHidden()) await page.locator("#settings .settings-themes").click();
      await page.locator(`#themes .theme-item[data-theme="${name}"]`).click();
    };
    const marked = () => page.locator("#themes .theme-item.on").getAttribute("data-theme");
    const mine = `# mine
language = "en" # English

[theme]
# colors
name = "light"  # change later

[themes.my-dark]
base = "solarized-dark"
accent = "#ff5f87"

[font]
family = "Palmterm Local"
`;
    writeFileSync(configPath, mine);
    tmux("send-keys", "-t", SESSION, "clear", "Enter");
    await openPage();
    expect(await termBg(page)).toBe("rgb(255, 255, 255)");

    // 一覧には組み込みのテーマ、その後ろに自分のテーマ（[themes.my-dark]）が並び、各行に名前と色見本、今のテーマに印
    await openSettings();
    await page.locator("#settings .settings-themes").click();
    await page.locator("#themes").waitFor({ state: "visible" });
    const items = page.locator("#themes .theme-item");
    expect(await items.evaluateAll((bs) => bs.map((b) => b.getAttribute("data-theme")))).toEqual([
      "default", "light", "solarized-dark", "solarized-light",
      "rose-pine", "rose-pine-moon", "rose-pine-dawn", "catppuccin-latte", "catppuccin-frappe", "catppuccin-macchiato", "catppuccin-mocha", "my-dark",
    ]);
    expect(await items.locator(".theme-name").allTextContents()).toEqual([
      "Default", "Light", "Solarized dark", "Solarized light",
      "Rosé Pine", "Rosé Pine Moon", "Rosé Pine Dawn", "Catppuccin Latte", "Catppuccin Frappé", "Catppuccin Macchiato", "Catppuccin Mocha",
      "my-dark",
    ]);
    expect(await marked()).toBe("light");
    const swatch = (name: string) =>
      page.locator(`#themes .theme-item[data-theme="${name}"] .theme-swatch`).evaluate((sw) => ({
        bg: getComputedStyle(sw).backgroundColor,
        fg: getComputedStyle(sw.querySelector(".theme-sample")!).color,
        sample: sw.querySelector(".theme-sample")!.textContent,
        colors: [...sw.querySelectorAll(".theme-color")].map((c) => getComputedStyle(c).backgroundColor),
      }));
    const sd = await swatch("solarized-dark");
    expect([sd.bg, sd.fg]).toEqual(["rgb(0, 43, 54)", "rgb(131, 148, 150)"]);
    expect(sd.sample).not.toBe("");
    expect(sd.colors).toHaveLength(16);
    expect(sd.colors.slice(0, 2)).toEqual(["rgb(7, 54, 66)", "rgb(220, 50, 47)"]);
    const lt = await swatch("light");
    expect([lt.bg, lt.fg]).toEqual(["rgb(255, 255, 255)", "rgb(31, 35, 40)"]);
    expect((await swatch("my-dark")).bg).toBe("rgb(0, 43, 54)"); // 自分のテーマは base の色

    // 行を押すと読み込み直さずにその色になり、name が書き換わり、印が移る
    await page.evaluate(() => ((window as unknown as { notReloaded: boolean }).notReloaded = true));
    await chooseTheme("my-dark");
    await waitUntil("色が変わる", async () => (await termBg(page)) === "rgb(0, 43, 54)");
    expect(await accent(page)).toBe("#ff5f87");
    await waitUntil("印が移る", async () => (await marked()) === "my-dark");
    expect(readFileSync(configPath, "utf8")).toBe(mine.replace(`name = "light"`, `name = "my-dark"`));
    expect(await page.evaluate(() => (window as unknown as { notReloaded?: boolean }).notReloaded)).toBe(true);

    // 一覧は開いたままで、続けて押して見比べられる
    expect(await page.locator("#themes").isVisible()).toBe(true);
    await chooseTheme("solarized-dark");
    await waitUntil("強調の色が戻る", async () => (await accent(page)) === "#859900");
    expect(await termBg(page)).toBe("rgb(0, 43, 54)");
    expect(await page.locator("#themes").isVisible()).toBe(true);
    await waitUntil("印が移る", async () => (await marked()) === "solarized-dark");
    expect(readFileSync(configPath, "utf8")).toBe(mine.replace(`name = "light"`, `name = "solarized-dark"`));
    await page.locator("#themes-close").click();

    // フォント：設定画面の「フォント」の一覧で「使う」を押すと、読み込み直さずに端末の文字がそのフォントになる
    await page.locator("#settings .settings-fonts").click();
    const row = page.locator(".font-file", { hasText: "Chosen.ttf" });
    await waitUntil("一覧に出る", async () => (await row.count()) === 1);
    await row.locator(".font-use").click();
    await waitUntil("使用中になる", async () => ((await row.locator(".font-name").textContent()) ?? "").includes("in use"));
    const { usedFont, cdp } = await fontProbe();
    expect(await usedFont("text")).toBe("Palmterm Chose");
    await cdp.detach();
    await page.locator("#fonts-close").click();
    const written = mine.replace(`name = "light"`, `name = "solarized-dark"`).replace(`family = "Palmterm Local"\n`, `family = "Palmterm Local"\nfile = "fonts/Chosen.ttf"\n`);
    expect(readFileSync(configPath, "utf8")).toBe(written);

    // 別の端末で読み込み直しても同じテーマ・フォント
    const other = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 } });
    try {
      const otherPage = await other.newPage();
      await login(otherPage);
      await otherPage.waitForFunction(() => document.querySelector(".term-row") !== null);
      expect(await termBg(otherPage)).toBe("rgb(0, 43, 54)");
      expect(
        await otherPage.evaluate(async () => {
          await document.fonts.ready;
          const served = [...document.fonts].find((f) => f.family.replace(/"/g, "") === "palmterm font 1");
          return [served?.status, getComputedStyle(document.documentElement).getPropertyValue("--mono-font").includes("palmterm font")];
        }),
      ).toEqual(["loaded", true]);
    } finally {
      await other.close();
    }

    // 「既定のフォント」に戻すと file の行だけ消える（一覧を閉じると設定画面に戻っているので、そこから開き直す）
    expect(await page.locator("#settings").isVisible()).toBe(true);
    await page.locator("#settings .settings-fonts").click();
    await page.locator(".font-default .font-use").click();
    await waitUntil("既定に戻る", async () => ((await page.locator(".font-default .font-name").textContent()) ?? "").includes("in use"));
    expect(readFileSync(configPath, "utf8")).toBe(mine.replace(`name = "light"`, `name = "solarized-dark"`));
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--mono-font").includes("palmterm font"))).toBe(false);
    await page.locator("#fonts-close").click();

    // 設定ファイルが無ければ作る
    rmSync(configPath, { force: true });
    await chooseTheme("light");
    await waitUntil("色が変わる", async () => (await termBg(page)) === "rgb(255, 255, 255)");
    expect(readFileSync(configPath, "utf8")).toBe(`version = 2\n\n[theme]\nname = "light"\n`);

    // 書き間違いがあって読めない設定ファイルには書かず、知らせる。色も変えない
    const bad = `[theme]\nname = "light"\nbackgroud = "#000000"\n`;
    writeFileSync(configPath, bad);
    await openPage();
    expect(await termBg(page)).toBe("rgb(30, 30, 30)");
    await chooseTheme("solarized-light");
    await waitUntil("知らせる", async () => ((await page.locator("#toast").textContent()) ?? "").includes("has a mistake"));
    expect(await page.locator("#toast").textContent()).toContain("theme.backgroud");
    expect(readFileSync(configPath, "utf8")).toBe(bad);
    expect(await termBg(page)).toBe("rgb(30, 30, 30)");
    expect(await marked()).toBe("default");

    rmSync(configPath, { force: true });
    await openPage();
  }, 30_000);

  it("設定画面で言語を選ぶと設定ファイルの language の行だけが書き換わり、読み込み直してその言語になる。無ければ足し、無いファイルは作る。別の端末で読み込み直しても同じ。読めない設定ファイルには書かず知らせる", async () => {
    const chooseLanguage = async (lang: string) => {
      await page.locator("#tmux-btn").click();
      await page.locator("#tmuxpanel .tmux-row").nth(2).locator("button").last().click(); // 「設定」（言語によらず最後のボタン）
      await page.locator("#settings").waitFor({ state: "visible" });
      const loaded = page.waitForEvent("load");
      await page.locator(`#settings .settings-language[data-lang="${lang}"]`).click();
      return loaded;
    };
    const settingsTitle = (p: Page) => p.evaluate(() => [document.documentElement.lang, document.getElementById("settings-title")?.textContent]);
    const mine = `# mine\r\nversion = 1 # first\r\nlanguage = "en" # English\r\n\r\n# colors\r\n[theme]\r\nname = "light"\r\n`;
    writeFileSync(configPath, mine);
    chmodSync(configPath, 0o640);
    await openPage();
    expect(await settingsTitle(page)).toEqual(["en", "Settings"]);

    // 選ぶと language の行だけが書き換わり（コメント・ほかの項目・並び順・CRLF・権限はそのまま）、読み込み直して日本語になる
    await chooseLanguage("ja");
    await page.waitForFunction(() => document.querySelector(".term-row") !== null);
    expect(await settingsTitle(page)).toEqual(["ja", "設定"]);
    expect(readFileSync(configPath, "utf8")).toBe(mine.replace(`language = "en"`, `language = "ja"`));
    expect(statSync(configPath).mode & 0o777).toBe(0o640);
    expect(await page.locator("#settings .settings-language.on").getAttribute("data-lang")).toBe("ja");

    // 別の端末で読み込み直しても日本語
    const other = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 } });
    try {
      const otherPage = await other.newPage();
      await login(otherPage);
      await otherPage.waitForFunction(() => document.querySelector(".term-row") !== null);
      expect(await settingsTitle(otherPage)).toEqual(["ja", "設定"]);
    } finally {
      await other.close();
    }

    // 行が無ければ最初のテーブルより前に足す
    const noLang = `# mine\nversion = 1\n\n# colors\n[theme]\nname = "light"\n`;
    writeFileSync(configPath, noLang);
    await openPage();
    await chooseLanguage("ja");
    await page.waitForFunction(() => document.querySelector(".term-row") !== null);
    expect(await settingsTitle(page)).toEqual(["ja", "設定"]);
    expect(readFileSync(configPath, "utf8")).toBe(noLang.replace(`version = 1\n`, `version = 1\nlanguage = "ja"\n`));

    // 設定ファイルが無ければ作る
    rmSync(configPath, { force: true });
    await openPage();
    await chooseLanguage("ja");
    await page.waitForFunction(() => document.querySelector(".term-row") !== null);
    expect(await settingsTitle(page)).toEqual(["ja", "設定"]);
    expect(readFileSync(configPath, "utf8")).toBe(`version = 2\nlanguage = "ja"\n`);

    // 書き間違いがあって読めない設定ファイルには書かず、知らせる。読み込み直さない
    const bad = `language = "ja"\n[theme]\nbackgroud = "#000000"\n`;
    writeFileSync(configPath, bad);
    await openPage();
    expect(await settingsTitle(page)).toEqual(["en", "Settings"]); // 読めないので既定の auto（このブラウザは英語）
    await page.evaluate(() => ((window as unknown as { __notReloaded: boolean }).__notReloaded = true));
    await page.locator("#tmux-btn").click();
    await page.locator('#tmuxpanel button[title^="Settings"]').click();
    await page.locator('#settings .settings-language[data-lang="ja"]').click();
    await waitUntil("知らせる", async () => ((await page.locator("#toast").textContent()) ?? "").includes("has a mistake"));
    expect(await page.locator("#toast").textContent()).toContain("theme.backgroud");
    expect(readFileSync(configPath, "utf8")).toBe(bad);
    expect(await page.evaluate(() => (window as unknown as { __notReloaded?: boolean }).__notReloaded)).toBe(true);

    rmSync(configPath, { force: true });
    await openPage();
  }, 45_000);

  it("設定が auto（無いときも）なら、画面・サーバーの応答・ログインのページはブラウザの言語。「自動」を選ぶと language = \"auto\" と書き、ブラウザの言語に戻る", async () => {
    const settingsTitle = (p: Page) => p.evaluate(() => [document.documentElement.lang, document.getElementById("settings-title")?.textContent]);
    // 「設定」は言語によらず tmux パネルの3行目の最後のボタン
    const openAnySettings = async (p: Page) => {
      await p.locator("#tmux-btn").click();
      await p.locator("#tmuxpanel .tmux-row").nth(2).locator("button").last().click();
      await p.locator("#settings").waitFor({ state: "visible" });
    };
    rmSync(configPath, { force: true });
    const ja = await browser.newContext({ locale: "ja-JP", viewport: { width: 400, height: 760 } });
    try {
      const p = await ja.newPage();
      await p.goto(loginURL(base));
      expect(await p.evaluate(() => document.documentElement.lang)).toBe("ja");
      expect(await p.locator("#login button[type=\"submit\"]").textContent()).toBe("ログイン");
      await p.locator('#login button[type="submit"]').click();
      await p.waitForURL(`${base}/`);
      await p.waitForFunction(() => document.querySelector(".term-row") !== null);
      expect(await settingsTitle(p)).toEqual(["ja", "設定"]);
      // サーバーが返す文も日本語
      const msg = await p.evaluate(async () => (await fetch("/api/config/appearance", { method: "POST", body: "{}" })).text());
      expect(msg.trim()).toBe("変更する項目がありません");
      await openAnySettings(p);
      expect(await p.locator("#settings .settings-language.on").getAttribute("data-lang")).toBe("auto");
      expect(await p.locator("#settings .settings-language").allTextContents()).toEqual(["自動", "日本語", "English"]);

      // English を選び、「自動」を選び直すと auto と書いて、ブラウザの言語（日本語）に戻る
      let loaded = p.waitForEvent("load");
      await p.locator('#settings .settings-language[data-lang="en"]').click();
      await loaded;
      await p.waitForFunction(() => document.querySelector(".term-row") !== null);
      expect(await settingsTitle(p)).toEqual(["en", "Settings"]);
      await openAnySettings(p);
      loaded = p.waitForEvent("load");
      await p.locator('#settings .settings-language[data-lang="auto"]').click();
      await loaded;
      await p.waitForFunction(() => document.querySelector(".term-row") !== null);
      expect(await settingsTitle(p)).toEqual(["ja", "設定"]);
      expect(readFileSync(configPath, "utf8")).toBe(`version = 2\nlanguage = "auto"\n`);
    } finally {
      await ja.close();
    }

    // 同じ設定でも、英語のブラウザでは英語
    await openPage();
    expect(await settingsTitle(page)).toEqual(["en", "Settings"]);

    rmSync(configPath, { force: true });
    await openPage();
  }, 45_000);
});

describe("複数行の送信", () => {
  it("ブラケットペーストで送り、中に終わりの印を仕込まれても貼り付けから抜け出せない", async () => {
    // 抜け出せてしまうと、続くコマンド（ここでは何もしない ":"）が実行される
    await page.locator("#line").fill("echo safe\x1b[201~\n: injected\n");
    await clearSent();
    await page.locator("#send").click();
    await waitUntil("送る", async () => (await sent()).includes("\r"));
    // tmux はブラケットペーストを有効にしている。印は最初と最後の1組だけ
    expect(await sent()).toEqual(["\x1b[200~echo safe[201~\r: injected\r\x1b[201~", "\r"]);
  });
});

describe("画像とコピー", () => {
  it("テキストボックスで添付した画像は、送信で先にパスを貼ってから文章と Enter を送る", async () => {
    await page.locator("#line").fill("look");
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    await page.locator("#upload-input").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: png });
    await waitUntil("アップロードが終わる", async () => (await page.locator('.att[data-status="done"]').count()) === 1);
    await page.locator("#send").click();
    await waitUntil("送り終わる", async () => (await sent()).includes("\r"), 5000);
    const out = await sent();
    expect(out).toHaveLength(3);
    // パスだけの貼り付け（tmux がブラケットペーストを有効にしているので印で囲む）
    expect(out[0]).toMatch(new RegExp(`^\\x1b\\[200~${uploadDir}/\\d{8}-\\d{6}-shot\\.png\\x1b\\[201~$`));
    expect(out.slice(1)).toEqual(["look", "\r"]);
    expect(await page.locator("#attachments").isHidden()).toBe(true);
  });

  it("ページを開いて端末を触らずに足した画像（ボタン・貼り付け）は、テキストボックスの上に並べて送るまで貼らない。端末を押してから足すとすぐ貼る", async () => {
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const done = () => page.locator('.att[data-status="done"]').count();
    const pastedPaths = async () => (await sent()).filter((s) => s.includes(uploadDir));
    // 開いた直後は wterm が端末にフォーカスを当てているが、端末は押していない
    expect(await page.evaluate(() => document.getElementById("term")!.contains(document.activeElement))).toBe(true);

    // 1枚目：画像のボタン
    await page.locator("#upload-input").setInputFiles({ name: "first.png", mimeType: "image/png", buffer: png });
    await waitUntil("1枚目のアップロードが終わる", async () => (await done()) === 1);
    expect(await page.locator("#attachments").isVisible()).toBe(true);

    // 2枚目：フォーカスのある所（端末）への貼り付け。PC のキーボードでは、先に Ctrl・Meta の keydown が届く
    for (const mod of ["Control", "Meta"]) {
      await page.keyboard.down(mod);
      await page.keyboard.press("v");
      await page.keyboard.up(mod);
    }
    await page.evaluate((bytes) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], "pasted.png", { type: "image/png" }));
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, [...png]);
    // 3枚目：もう一度ボタン
    await page.locator("#upload-input").setInputFiles({ name: "third.png", mimeType: "image/png", buffer: png });
    await waitUntil("3枚のアップロードが終わる", async () => (await done()) === 3);
    await page.waitForTimeout(300);
    expect(await pastedPaths()).toEqual([]);

    // 端末を押して直接入力にしてから足すと、今までどおりすぐ貼る（添付欄には足さない）
    await page.locator("#term").click();
    await page.locator("#upload-input").setInputFiles({ name: "direct.png", mimeType: "image/png", buffer: png });
    await waitUntil("すぐ貼る", async () => (await pastedPaths()).length === 1, 5000);
    expect((await pastedPaths())[0]).toMatch(/direct\.png/);
    expect(await page.locator(".att").count()).toBe(3);
  });

  it("ページを開いて端末で打ってから足した画像は、すぐ貼る", async () => {
    await page.keyboard.type(":");
    await page.locator("#upload-input").setInputFiles({ name: "typed.png", mimeType: "image/png", buffer: Buffer.from("89504e470d0a1a0a", "hex") });
    await waitUntil("すぐ貼る", async () => (await sent()).some((s) => s.includes(`${uploadDir}/`) && s.includes("typed.png")), 5000);
    expect(await page.locator("#attachments").isHidden()).toBe(true);
  });

  it("画像を送った直後に切れても、文章は消さずに残す", async () => {
    await page.locator("#line").fill("after image");
    await page.locator("#upload-input").setInputFiles({ name: "cut.png", mimeType: "image/png", buffer: Buffer.from("89504e47", "hex") });
    await waitUntil("アップロードが終わる", async () => (await page.locator('.att[data-status="done"]').count()) === 1);
    await page.locator("#send").click();
    await waitUntil("パスを送る", async () => (await sent()).some((s) => s.includes("cut.png")));
    await page.evaluate(() => (window as unknown as { __sockets: WebSocket[] }).__sockets.at(-1)!.close()); // 画像のあとの待ちの間に切れる
    await page.waitForTimeout(600);
    expect(await page.inputValue("#line")).toBe("after image");
    expect(await page.locator("#toast").textContent()).toContain("Not connected");
    expect((await sent()).some((s) => s.includes("after image"))).toBe(false);
  });

  it("コピーモードで tmux の履歴を出す", async () => {
    tmux("send-keys", "-t", SESSION, "echo history$((2+3))", "Enter");
    await waitUntil("出力", () => paneText().includes("history5"));
    await page.locator("#copy").click();
    await page.locator("#tab-history").click();
    await waitUntil("履歴が出る", async () => (await page.locator("#copy-text").textContent())?.includes("\nhistory5\n") ?? false);
    await page.locator("#copy-close").click();
    expect(await page.locator("#copymode").isHidden()).toBe(true);
  });
});

describe("大きい画面の板", () => {
  /** 板の位置と大きさ、周りの幕が見えているか。 */
  const layout = (id: string) =>
    page.evaluate((id) => {
      const r = document.getElementById(id)!.getBoundingClientRect();
      const backdrop = document.getElementById("sheet-backdrop")!;
      return { x: r.x, y: r.y, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, backdrop: getComputedStyle(backdrop).display !== "none" };
    }, id);

  /** 浮いて中央に出ているか（幅は 560px（2列の設定画面は 900px か画面の9割）、高さは画面の8割まで、周りは暗い）。 */
  async function expectFloating(id: string, width = 560) {
    await page.locator(`#${id}`).waitFor({ state: "visible" });
    const l = await layout(id);
    expect(l.backdrop).toBe(true);
    expect(l.w).toBeCloseTo(width, 0);
    expect(l.h).toBeLessThanOrEqual(l.vh * 0.8 + 1);
    expect(l.h).toBeGreaterThan(50);
    expect(Math.abs(l.x + l.w / 2 - l.vw / 2)).toBeLessThan(2);
    expect(Math.abs(l.y + l.h / 2 - l.vh / 2)).toBeLessThan(2);
  }

  /** 全画面で出ているか（幕は出ない）。 */
  async function expectFullScreen(id: string) {
    await page.locator(`#${id}`).waitFor({ state: "visible" });
    const l = await layout(id);
    expect(l.backdrop).toBe(false);
    expect([l.x, l.y, l.w, l.h]).toEqual([0, 0, l.vw, l.vh]);
  }

  /** 暗い所（左上の隅）を押す。 */
  const clickBackdrop = () => page.mouse.click(5, 5);

  /** 設定画面の右の列に、その一覧だけが出ているか（左の設定の行より右に並び、もう一方は隠れている）。 */
  async function expectSide(id: "devices" | "fonts" | "themes") {
    await page.locator(`#${id}`).waitFor({ state: "visible" });
    for (const other of ["devices", "fonts", "themes"].filter((o) => o !== id)) {
      expect(await page.locator(`#${other}`).isHidden()).toBe(true);
    }
    // 板と一覧は同じ瞬間に測る（読み込み中に一覧の中身が変わっても食い違わないように）。
    const [settings, rows, side] = await page.evaluate((ids) => {
      return ids.map((i) => {
        const r = document.getElementById(i)!.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      });
    }, ["settings", "settings-body", id]);
    expect(side.x).toBeGreaterThanOrEqual(rows.x + rows.w - 1);
    expect(side.x + side.w).toBeLessThanOrEqual(settings.x + settings.w + 1);
    expect(side.y).toBeGreaterThanOrEqual(settings.y - 1);
    expect(side.y + side.h).toBeLessThanOrEqual(settings.y + settings.h + 1);
    expect(side.w).toBeGreaterThan(300);
    expect(await page.locator(`#${id}-close`).isVisible()).toBe(false); // 設定画面と一緒に閉じる
  }

  it("幅 700px 以上かつ高さ 600px 以上では、板が周りを暗くして中央に浮き、暗い所か Esc で閉じる。設定画面は2列で、右に「ログイン中の端末」・フォント・テーマの一覧が出る", async () => {
    await page.setViewportSize({ width: 1024, height: 768 });
    try {
      // 設定画面：幅 900px の2列で、開いた直後の右は端末の一覧。暗い所で閉じる
      await openSettings();
      await expectFloating("settings", 900);
      await expectSide("devices");
      await waitUntil("端末の一覧が出る", async () => (await page.locator("#settings .device.current").count()) === 1);
      await clickBackdrop();
      expect(await page.locator("#settings").isHidden()).toBe(true);
      expect(await page.locator("#devices").isHidden()).toBe(true);
      expect(await page.locator("#sheet-backdrop").isHidden()).toBe(true);

      // 左で押した方が右に出る。Esc で設定画面ごと閉じる
      await openSettings();
      await page.locator("#settings .settings-fonts").click();
      await expectSide("fonts");
      await page.locator("#settings .settings-devices").click();
      await expectSide("devices");
      await page.locator("#settings .settings-themes").click();
      await expectSide("themes");
      expect(await page.locator("#settings-body button.on:not(.settings-language)").evaluateAll((bs) => bs.map((b) => b.className))).toEqual([
        "settings-themes on",
      ]);
      // 右のテーマの一覧で選んでも、一覧は右に出たまま
      await page.locator('#themes .theme-item[data-theme="light"]').click();
      await waitUntil("印が移る", async () => (await page.locator("#themes .theme-item.on").getAttribute("data-theme")) === "light");
      await expectSide("themes");
      await page.locator('#themes .theme-item[data-theme="default"]').click();
      await waitUntil("印が戻る", async () => (await page.locator("#themes .theme-item.on").getAttribute("data-theme")) === "default");
      rmSync(configPath, { force: true }); // 書き戻した設定ファイルは残さない
      await page.locator("#settings .settings-fonts").click();
      await expectSide("fonts");
      await page.keyboard.press("Escape");
      expect(await page.locator("#settings").isHidden()).toBe(true);
      expect(await page.locator("#fonts").isHidden()).toBe(true);
      expect(await page.locator("#themes").isHidden()).toBe(true);

      // 開き直すと右はまた端末の一覧
      await openSettings();
      await expectSide("devices");
      await page.locator("#settings-close").click();
      expect(await page.locator("#settings").isHidden()).toBe(true);

      // 狭い画面（800×700）では板は画面の9割の幅
      await page.setViewportSize({ width: 800, height: 700 });
      await openSettings();
      await expectFloating("settings", 720);
      await expectSide("devices");
      await page.keyboard.press("Escape");

      // 履歴/クリップボード：Esc でも暗い所でも閉じ、端末に Esc を送らない
      await clearSent();
      await page.locator("#copy").click();
      await page.locator("#tab-history").click();
      await expectFloating("copymode");
      await page.keyboard.press("Escape");
      expect(await page.locator("#copymode").isHidden()).toBe(true);
      expect((await sent()).some((s) => s.includes("\x1b"))).toBe(false);
      await page.locator("#copy").click();
      await expectFloating("copymode");
      await waitUntil("履歴が出る", async () => (await page.locator("#copy-text").textContent())?.includes("$") ?? false);
      await clickBackdrop();
      expect(await page.locator("#copymode").isHidden()).toBe(true);
      expect(await page.locator("#copy-text").textContent()).toBe(""); // 閉じるボタンと同じ片付け
    } finally {
      await page.setViewportSize({ width: 400, height: 760 });
    }
  });

  it("2列の設定画面は、右の一覧を読み込み終えても切り替えても、板の位置と高さが変わらない（収まらない分は一覧の中でスクロールする）", async () => {
    await page.setViewportSize({ width: 1024, height: 768 });
    try {
      const rect = () =>
        page.evaluate(() => {
          const r = document.getElementById("settings")!.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        });
      /** 右の一覧の中身の欄が板からはみ出さず、収まらない分はその中でスクロールするか。 */
      const expectScrollsInside = (listId: string) =>
        page.evaluate((listId) => {
          const s = document.getElementById("settings")!.getBoundingClientRect();
          const list = document.getElementById(listId)!;
          const r = list.getBoundingClientRect();
          return {
            inside: r.bottom <= s.bottom + 1 && r.top >= s.top - 1,
            scrolls: list.scrollHeight <= list.clientHeight + 1 || ["auto", "scroll"].includes(getComputedStyle(list).overflowY),
          };
        }, listId);

      await openSettings();
      await expectSide("devices");
      await waitUntil("端末の一覧が出る", async () => (await page.locator("#settings .device.current").count()) === 1);
      const first = await rect();
      expect(first.h).toBeCloseTo(768 * 0.8, 0);
      expect(await expectScrollsInside("device-list")).toEqual({ inside: true, scrolls: true });

      await page.locator("#settings .settings-fonts").click();
      await expectSide("fonts");
      expect(await rect()).toEqual(first); // 読み込み前
      await waitUntil(
        "フォントの一覧を読み終える",
        async () => (await page.locator("#font-list li").count()) > 0 && !((await page.locator("#font-list").textContent()) ?? "").includes("Loading"),
      );
      expect(await rect()).toEqual(first); // 読み込み後
      expect(await expectScrollsInside("font-list")).toEqual({ inside: true, scrolls: true });

      await page.locator("#settings .settings-themes").click();
      await expectSide("themes");
      await waitUntil("テーマの一覧が出る", async () => (await page.locator("#themes .theme-item").count()) > 0);
      expect(await rect()).toEqual(first);
      expect(await expectScrollsInside("theme-list")).toEqual({ inside: true, scrolls: true });

      await page.locator("#settings .settings-devices").click();
      await expectSide("devices");
      expect(await rect()).toEqual(first);
      await page.keyboard.press("Escape");
    } finally {
      await page.setViewportSize({ width: 400, height: 760 });
    }
  });

  it("それより小さい画面（スマホの縦・横、幅だけ広い画面）では今までどおり全画面で出る。設定画面は1列で、一覧は設定画面に代わって出て、閉じると設定画面に戻る", async () => {
    for (const size of [
      { width: 400, height: 760 },
      { width: 760, height: 400 },
      { width: 1024, height: 560 },
      { width: 680, height: 1000 },
    ]) {
      await page.setViewportSize(size);
      try {
        await openSettings();
        await expectFullScreen("settings");
        expect(await page.locator("#devices").isHidden()).toBe(true); // 1列で、一覧は押すまで出ない
        await page.locator("#settings .settings-fonts").click();
        await expectFullScreen("fonts");
        await page.locator("#fonts-close").click();
        await expectFullScreen("settings");
        await page.locator("#settings .settings-themes").click();
        await expectFullScreen("themes");
        await page.locator("#themes-close").click();
        await expectFullScreen("settings");
        await page.locator("#settings .settings-devices").click();
        await expectFullScreen("devices");
        await page.locator("#devices-close").click();
        await expectFullScreen("settings");
        await page.locator("#settings-close").click();
        await page.locator("#copy").click();
        await expectFullScreen("copymode");
        await page.locator("#copy-close").click();
        expect(await page.locator("#copymode").isHidden()).toBe(true);
      } finally {
        await page.setViewportSize({ width: 400, height: 760 });
      }
    }
  });
});

describe("タッチ操作", () => {
  let cdp: CDPSession;
  beforeAll(async () => {
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  });
  afterAll(async () => {
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.detach();
  });

  /** 指の操作を送る（CDP の Input.dispatchTouchEvent）。points は指ごとの [x, y]。 */
  async function touch(type: "touchStart" | "touchMove" | "touchEnd", points: [number, number][]) {
    await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  }
  const fontSize = () => page.evaluate(() => document.getElementById("term")!.style.getPropertyValue("--term-font-size"));

  it("2本指で広げると文字が大きくなり、離したら保存する", async () => {
    await page.evaluate(() => localStorage.removeItem("palmterm.fontSize"));
    await openPage();
    expect(await fontSize()).toBe("13px");
    await touch("touchStart", [[150, 200], [250, 200]]);
    for (const d of [60, 80, 100]) await touch("touchMove", [[200 - d, 200], [200 + d, 200]]);
    await touch("touchEnd", []);
    expect(await fontSize()).toBe("26px"); // 指の間が 100px → 200px
    expect(await page.evaluate(() => localStorage.getItem("palmterm.fontSize"))).toBe("26");

    // 上限（32px）より大きくはならない
    await touch("touchStart", [[190, 200], [210, 200]]);
    await touch("touchMove", [[100, 200], [300, 200]]);
    await touch("touchEnd", []);
    expect(await fontSize()).toBe("32px");
    await page.evaluate(() => localStorage.removeItem("palmterm.fontSize"));
  });

  async function tapKey(label: string) {
    const box = (await key(label).boundingBox())!;
    const at: [number, number] = [box.x + box.width / 2, box.y + box.height / 2];
    await touch("touchStart", [at]);
    await touch("touchEnd", []);
  }
  const focused = () => page.evaluate(() => (document.activeElement?.closest("#term") ? "term" : document.activeElement?.id || document.activeElement?.tagName));

  it("キーボードが出ていないときにキーバーを指で押しても、キーボードを出さない（入力欄のフォーカスを外す）", async () => {
    expect(await focused()).toBe("term"); // wterm は起動時に自分の入力欄にフォーカスする
    await tapKey("Ctrl");
    expect(await focused()).toBe("BODY");
    expect(await key("Ctrl").getAttribute("data-state")).toBe("once");
    await tapKey("Esc");
    expect(await sent()).toEqual(["\x1b"]);
  });

  it("キーボードが出ているときは、キーバーを押してもフォーカスを残す（キーボードを閉じない）", async () => {
    await page.locator("#line").focus();
    await page.setViewportSize({ width: 400, height: 400 }); // キーボードが出て画面が縮んだ
    try {
      // 下の段が新しい高さに収まるまで待つ
      await waitUntil("縮んだ画面に収まる", async () => ((await page.locator("#inputbar").boundingBox())?.y ?? 999) < 400);
      await tapKey("Esc");
      expect(await focused()).toBe("line");
      expect(await sent()).toEqual(["\x1b"]);
    } finally {
      await page.setViewportSize({ width: 400, height: 760 });
    }
  });

  it("入力欄にフォーカスがあっても、長押ししてから指を動かすと端末の文字を選べる（スクロールしない）", async () => {
    const box = await markerRow("TOUCHSELECT");
    await page.locator("#line").focus();
    const y = box.y + box.height / 2;
    await touch("touchStart", [[box.x + 2, y]]);
    await page.waitForTimeout(600); // 長押し
    expect(await focused()).toBe("BODY"); // 選んだ文字をコピーできるように入力欄から外す
    for (let x = box.x + 20; x <= box.x + 90; x += 10) await touch("touchMove", [[x, y]]);
    await touch("touchEnd", []);
    expect(await page.evaluate(() => getSelection()!.toString())).toContain("echo TOUCH");
    expect(tmux("display-message", "-p", "-t", SESSION, "#{pane_in_mode}")).toBe("0");
    await page.evaluate(() => getSelection()!.removeAllRanges());
  });

  it("シェルの上で下へスワイプすると tmux の履歴をさかのぼる", async () => {
    await page.evaluate(() => localStorage.removeItem("palmterm.fontSize"));
    await openPage();
    for (let i = 0; i < 40; i++) tmux("send-keys", "-t", SESSION, `echo swipe${i}`, "Enter");
    await waitUntil("出力", () => paneText().includes("swipe39"));
    await touch("touchStart", [[200, 100]]);
    for (let y = 120; y <= 400; y += 20) await touch("touchMove", [[200, y]]);
    await page.waitForTimeout(100);
    await touch("touchEnd", []);
    await waitUntil("コピーモードでさかのぼる", () => {
      const [mode, pos] = tmux("display-message", "-p", "-t", SESSION, "#{pane_in_mode} #{scroll_position}").split(" ");
      return mode === "1" && Number(pos) > 5;
    });
    tmux("send-keys", "-t", SESSION, "-X", "cancel");
  });

  it("シェルの上でマウスのホイールを回しても tmux の履歴をさかのぼる（シェルはマウスを受け取らない）", async () => {
    for (let i = 0; i < 40; i++) tmux("send-keys", "-t", SESSION, `echo wheel${i}`, "Enter");
    await waitUntil("出力", () => paneText().includes("wheel39"));
    await page.mouse.move(200, 200);
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -100);
    await waitUntil("コピーモードでさかのぼる", () => {
      const [mode, pos] = tmux("display-message", "-p", "-t", SESSION, "#{pane_in_mode} #{scroll_position}").split(" ");
      return mode === "1" && Number(pos) > 5;
    });
    tmux("send-keys", "-t", SESSION, "-X", "cancel");
  });
});

describe("LAN（HTTPS）", () => {
  it("自分で署名した証明書の HTTPS でログインでき、端末につながり、クリップボードを読める安全な接続になる", async () => {
    const context = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 }, ignoreHTTPSErrors: true });
    try {
      const lan = await context.newPage();
      await login(lan, lanBase);
      expect(lan.url()).toBe(`${lanBase}/`);
      const cookie = (await context.cookies()).find((c) => c.name === "palmterm_token");
      expect(cookie?.secure).toBe(true);
      await lan.waitForFunction(() => document.querySelector(".term-row") !== null);
      await waitUntil("つながる", async () => lan.locator("#status").isHidden());
      // HTTPS なので、ブラウザのクリップボードの機能（読み取りを含む）が使える安全な接続になっている
      expect(await lan.evaluate(() => window.isSecureContext && typeof navigator.clipboard?.readText === "function")).toBe(true);

      await lan.locator("#line").fill("echo lan$((1+2))");
      await lan.locator("#send").click();
      await waitUntil("lan3 が出る", () => paneText().includes("\nlan3\n"));
    } finally {
      await context.close();
    }
  });
});

describe("別のサイトから", () => {
  it("ログイン済みでも、別のサイトのページからは tmux を操作できない", async () => {
    const before = tmux("list-windows", "-t", SESSION).split("\n").length;
    // localhost は 127.0.0.1 とは別のサイト。そこから Cookie 付きで POST させる。
    const other = await page.context().newPage();
    await other.goto(base.replace("127.0.0.1", "localhost") + "/nothing");
    const status = await other.evaluate(async (target) => {
      try {
        const r = await fetch(`${target}/api/tmux`, { method: "POST", credentials: "include", body: '{"action":"new-window"}' });
        return r.status;
      } catch {
        return "blocked";
      }
    }, base);
    await other.close();
    expect(status === 401 || status === "blocked").toBe(true);
    expect(tmux("list-windows", "-t", SESSION).split("\n")).toHaveLength(before);
  });
});

describe("ログイン中の端末", () => {
  it("一覧で端末に名前を付けられ、ほかの端末を取り消すとその端末はつながらなくなり、自分はログアウトできる", async () => {
    const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
    const phoneContext = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 }, userAgent: IPHONE });
    const pcContext = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 } });
    try {
      // 使い捨ての URL を開くと名前の欄（自動の名前を薄く出す）と「ログイン」ボタンのページが出る。押すとログインし、同じ URL はもう使えない
      const phone = await phoneContext.newPage();
      const url = loginURL();
      await phone.goto(url);
      expect(await phone.locator("#name").getAttribute("placeholder")).toBe("iPhone · Safari");
      await phone.goto(url);
      await phone.locator('#login button[type="submit"]').click();
      await phone.waitForURL(`${base}/`);
      await waitUntil("スマホがつながる", async () => (await phone.locator(".term-row").count()) > 0 && (await phone.locator("#status").isHidden()));
      const pc = await pcContext.newPage();
      expect((await pc.goto(url))?.status()).toBe(401);
      await login(pc);
      await pc.waitForFunction(() => document.querySelector(".term-row") !== null);

      // 設定画面から一覧を開く。自分には印が付き、ボタンはログアウト
      await openSettings(pc);
      await pc.locator("#settings .settings-devices").click();
      const phoneRow = pc.locator(".device", { hasText: "iPhone · Safari" });
      await waitUntil("一覧が出る", async () => (await phoneRow.count()) === 1);
      const me = pc.locator(".device.current");
      expect(await me.count()).toBe(1);
      expect(await me.locator(".device-revoke").textContent()).toBe("Log out");

      // 名前を押して付ける。付けた名前が出て、自動の名前は下の行に残る。空にすると戻る
      await phoneRow.locator(".device-name").click();
      await pc.locator(".device-name-input").fill("仕事用スマホ");
      await pc.locator(".device-name-input").press("Enter");
      await waitUntil("名前が付く", async () => (await phoneRow.locator(".device-name").textContent()) === "仕事用スマホ");
      expect(await phoneRow.locator(".device-meta").textContent()).toContain("iPhone · Safari");
      await phoneRow.locator(".device-name").click();
      await pc.locator(".device-name-input").fill("");
      await pc.locator(".device-name-input").press("Enter");
      await waitUntil("自動の名前に戻る", async () => (await phoneRow.locator(".device-name").textContent()) === "iPhone · Safari");
      await phoneRow.locator(".device-name").click();
      await pc.locator(".device-name-input").fill("仕事用スマホ");
      await pc.locator(".device-name-input").press("Enter");
      await waitUntil("名前が付く", async () => (await phoneRow.locator(".device-name").textContent()) === "仕事用スマホ");

      // スマホを2回押しで取り消す。スマホはつなぎ直さず、ログインし直す案内になる
      await phoneRow.locator(".device-revoke").click();
      expect(await phoneRow.locator(".device-revoke").textContent()).toBe("Revoke?");
      await phoneRow.locator(".device-revoke").click();
      await waitUntil("一覧から消える", async () => (await phoneRow.count()) === 0);
      await waitUntil("スマホがログインし直す案内になる", async () => ((await phone.textContent("body").catch(() => "")) ?? "").includes("palmterm url"), 10_000);

      // 自分をログアウトする
      await me.locator(".device-revoke").click();
      await me.locator(".device-revoke").click();
      await waitUntil("ログインし直す案内になる", async () => ((await pc.textContent("body").catch(() => "")) ?? "").includes("palmterm url"));
      expect((await pcContext.cookies()).find((c) => c.name === "palmterm_token")).toBeUndefined();

      // ほかの端末（いつもの画面）はそのまま使える
      await page.locator("#line").fill("echo still$((2+3))");
      await page.locator("#send").click();
      await waitUntil("still5 が出る", () => paneText().includes("\nstill5\n"));
    } finally {
      await phoneContext.close();
      await pcContext.close();
    }
  });
});

describe("ホーム画面のアプリ", () => {
  it("画面は display: standalone とアイコンの manifest を読み、ログインの記録が無ければログイン用の URL を貼ってログインできる", async () => {
    // 画面が読む manifest（ログインしていない別の記録からも取れる）
    const href = await page.locator('link[rel="manifest"]').getAttribute("href");
    expect(href).toBe("/manifest.webmanifest");
    expect(await page.locator('link[rel="apple-touch-icon"]').getAttribute("href")).toBe("/icons/icon-180.png");

    // ブラウザとログインの記録が分かれたホーム画面のアプリ（Cookie の無い別の記録）
    const app = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 } });
    try {
      const p = await app.newPage();
      const manifest = await (await p.request.get(`${base}${href}`)).json();
      expect(manifest.display).toBe("standalone");
      expect(manifest.start_url).toBe("/");
      for (const icon of manifest.icons as { src: string }[]) {
        const r = await p.request.get(`${base}${icon.src}`);
        expect(r.status()).toBe(200);
        expect(r.headers()["content-type"]).toBe("image/png");
      }

      // start_url を開くと、ログイン用の URL を貼る欄が出る。貼って「次へ」→「ログイン」で端末が使える
      expect((await p.goto(`${base}/`))?.status()).toBe(401);
      expect(await p.locator('link[rel="manifest"]').getAttribute("href")).toBe("/manifest.webmanifest");
      await p.locator("#paste #token").fill(loginURL());
      await p.locator('#paste button[type="submit"]').click();
      await p.locator('#login button[type="submit"]').click();
      await p.waitForURL(`${base}/`);
      await waitUntil("つながる", async () => (await p.locator(".term-row").count()) > 0 && (await p.locator("#status").isHidden()));
      await p.locator("#line").fill("echo app$((4+5))");
      await p.locator("#send").click();
      await waitUntil("app9 が出る", () => paneText().includes("\napp9\n"));
    } finally {
      await app.close();
    }
  });
});

describe("ホームバーの余白", () => {
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";

  /** userAgent を名乗る記録でログインし、ホームバーの分の余白（34px）がある画面として開く。 */
  async function openAs(userAgent: string) {
    const ctx = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 }, userAgent });
    const p = await ctx.newPage();
    const cdp = await ctx.newCDPSession(p);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34 } });
    await login(p);
    await waitUntil("つながる", async () => (await p.locator(".term-row").count()) > 0 && (await p.locator("#status").isHidden()));
    const viewport = () => p.locator('meta[name="viewport"]').getAttribute("content");
    const bar = () =>
      p.evaluate(() => {
        const el = document.getElementById("inputbar")!;
        return { pad: getComputedStyle(el).paddingBottom, bottom: el.getBoundingClientRect().bottom, height: window.visualViewport!.height };
      });
    return { ctx, p, viewport, bar };
  }

  it("iPhone では画面の端まで描き、下の段にホームバーの分の余白を付ける。キーボードが出ている間は付けない", async () => {
    const { ctx, p, viewport, bar } = await openAs(IPHONE);
    try {
      expect(await viewport()).toContain("viewport-fit=cover");
      expect((await bar()).pad).toBe("38px"); // 4px + ホームバーの 34px
      expect((await bar()).bottom).toBeLessThanOrEqual(760);

      // キーボードが出て見えている範囲が縮むと、余白を外し、下の段は見えている範囲の下端に付く
      await p.setViewportSize({ width: 400, height: 420 });
      await waitUntil("余白が外れる", async () => (await bar()).pad === "4px");
      const b = await bar();
      expect(b.bottom).toBeLessThanOrEqual(b.height + 0.5);
      expect(b.bottom).toBeGreaterThan(b.height - 1);

      await p.setViewportSize({ width: 400, height: 760 });
      await waitUntil("余白が戻る", async () => (await bar()).pad === "38px");
    } finally {
      await ctx.close();
    }
  });

  it("iPhone の Safari のツールバーの色の元（画面全体の固定の要素の背景と theme-color）はテーマの背景色で、設定でテーマを変えるとその色に変わる", async () => {
    const { ctx, p } = await openAs(IPHONE);
    try {
      const colors = () =>
        p.evaluate(() => ({
          app: getComputedStyle(document.getElementById("app")!).backgroundColor,
          body: getComputedStyle(document.body).backgroundColor,
          meta: document.querySelector('meta[name="theme-color"]')!.getAttribute("content"),
        }));
      expect(await colors()).toEqual({ app: "rgb(30, 30, 30)", body: "rgb(30, 30, 30)", meta: "#1e1e1e" });

      await openSettings(p);
      await p.locator("#settings .settings-themes").click();
      await p.locator('#themes .theme-item[data-theme="light"]').click();
      await waitUntil("明るいテーマの色になる", async () => (await colors()).app === "rgb(255, 255, 255)");
      expect(await colors()).toEqual({ app: "rgb(255, 255, 255)", body: "rgb(255, 255, 255)", meta: "#ffffff" });

      // 読み込み直すと、設定（/api/config）が届く前から、端まで描いて明るいテーマの色になっている
      let release = () => {};
      let requested = false;
      const held = new Promise<void>((r) => (release = r));
      await p.route("**/api/config", async (route) => {
        requested = true;
        await held;
        await route.continue();
      });
      await p.reload({ waitUntil: "domcontentloaded" });
      await waitUntil("画面が設定を待っている", async () => requested);
      expect(await colors()).toEqual({ app: "rgb(255, 255, 255)", body: "rgb(255, 255, 255)", meta: "#ffffff" });
      expect(await p.locator('meta[name="viewport"]').getAttribute("content")).toContain("viewport-fit=cover");
      release();
      await waitUntil("つながり直す", async () => (await p.locator(".term-row").count()) > 0 && (await p.locator("#status").isHidden()));
      expect(await colors()).toEqual({ app: "rgb(255, 255, 255)", body: "rgb(255, 255, 255)", meta: "#ffffff" });
    } finally {
      await ctx.close();
    }
  });

  it("Android では画面の端まで描かず（キーボードで下の段が潜らないように）、キーボードを出しても下の段は見えている範囲に収まる", async () => {
    const { ctx, p, viewport, bar } = await openAs(ANDROID);
    try {
      expect(await viewport()).not.toContain("viewport-fit");
      await p.setViewportSize({ width: 400, height: 420 });
      // 見えている範囲が縮んでから画面を合わせ直すまでに少し間があるので、下の段が収まるまで待つ
      await waitUntil("高さが合う", async () => {
        const b = await bar();
        return b.height === 420 && b.bottom <= 420.5;
      });
    } finally {
      await ctx.close();
    }
  });
});

describe("ブラウザの受け渡し", () => {
  it("tmux の中のプログラムが開こうとした URL を画面に知らせ、押すと新しいタブで開く", async () => {
    // tmux の中のプログラムは BROWSER（palmterm-open）でブラウザを開く
    expect(tmux("show-environment", "-g", "BROWSER")).toMatch(/^BROWSER=.*\/palmterm-open$/);
    const target = `${base}/nothing?from=relay`;
    execFileSync(BINARY, ["open", target], { env });
    const bar = page.locator("#linkbar");
    await waitUntil("知らせが出る", async () => bar.isVisible());
    expect(await bar.textContent()).toContain(target);

    const [opened] = await Promise.all([page.context().waitForEvent("page"), page.locator("#linkbar-open").click()]);
    expect(opened.url()).toBe(target);
    await opened.close();
    expect(await bar.isHidden()).toBe(true);

    // × で閉じられる
    execFileSync(BINARY, ["open", target], { env });
    await waitUntil("知らせが出る", async () => bar.isVisible());
    await page.locator("#linkbar-close").click();
    expect(await bar.isHidden()).toBe(true);
  });
});


describe("palmterm notify", () => {
  it("tmux の中で打つと、つながっているすべての画面に文とウィンドウの帯が出て、押すとそのウィンドウに移る。× でも消える。文を省くと画面の言語の「完了しました」。palmterm が動いていなくても 0 で終わる", async () => {
    const other = await browser.newContext({ locale: "en-US", viewport: { width: 400, height: 760 } });
    try {
      const otherPage = await other.newPage();
      await login(otherPage);
      await otherPage.waitForFunction(() => document.querySelector(".term-row") !== null);
      await waitUntil("2つの画面がつながる", () => tmux("list-clients").split("\n").length === 2);

      // ウィンドウ 1（build）で打ち、画面はウィンドウ 0 に戻しておく
      tmux("new-window", "-t", SESSION, "-n", "build");
      tmux("set-option", "-w", "-t", `${SESSION}:1`, "automatic-rename", "off");
      tmux("send-keys", "-t", `${SESSION}:1`, `${BINARY} notify ビルドが終わった`, "Enter");
      for (const p of [page, otherPage]) {
        const bar = p.locator("#notices .notifybar");
        await waitUntil("帯が出る", async () => (await bar.count()) === 1);
        expect(await bar.locator(".notifybar-window").textContent()).toBe("1:build");
        expect(await bar.locator(".notifybar-text").textContent()).toBe("ビルドが終わった");
      }
      tmux("select-window", "-t", `${SESSION}:0`);

      // 帯を押すとウィンドウ 1 に切り替わって消える（ほかの画面の帯はそのまま）
      await page.locator("#notices .notifybar-body").click();
      await waitUntil("ウィンドウ 1 に移る", () => tmux("display-message", "-p", "-t", SESSION, "#{window_index}") === "1");
      expect(await page.locator("#notices .notifybar").count()).toBe(0);
      expect(await otherPage.locator("#notices .notifybar").count()).toBe(1);
      await otherPage.locator("#notices .notifybar-close").click();
      expect(await otherPage.locator("#notices .notifybar").count()).toBe(0);
    } finally {
      await other.close();
    }

    // 文を省くと「完了しました」（英語の設定なら Done）
    tmux("send-keys", "-t", SESSION, `${BINARY} notify`, "Enter");
    await waitUntil("Done の帯が出る", async () => (await page.locator("#notices .notifybar-text").textContent().catch(() => "")) === "Done");
    writeFileSync(configPath, `language = "ja"\n`);
    await openPage();
    tmux("send-keys", "-t", SESSION, `${BINARY} notify`, "Enter");
    await waitUntil("「完了しました」の帯が出る", async () => (await page.locator("#notices .notifybar-text").textContent().catch(() => "")) === "完了しました");

    // palmterm が動いていない（ソケットが無い）ときは、標準エラーにそう出して 0 で終わる
    const empty = mkdtempSync("/tmp/pt-e2e-none-");
    try {
      const r = spawnSync(BINARY, ["notify", "x"], { env: { ...env, XDG_RUNTIME_DIR: empty }, encoding: "utf8" });
      expect(r.status).toBe(0);
      expect(r.stderr).toContain("palmterm is not running");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("renumber-windows が on で番号がずれても、帯を押すと打ったウィンドウに移る。打ったウィンドウが閉じられていれば、帯が消えるだけで移らない", async () => {
    tmux("set-option", "-t", SESSION, "renumber-windows", "on");
    try {
      tmux("new-window", "-t", SESSION);
      tmux("new-window", "-t", SESSION, "-n", "build");
      tmux("set-option", "-w", "-t", `${SESSION}:2`, "automatic-rename", "off");
      tmux("send-keys", "-t", `${SESSION}:2`, `${BINARY} notify ビルドが終わった`, "Enter");
      const bar = page.locator("#notices .notifybar");
      await waitUntil("帯が出る", async () => (await bar.count()) === 1);
      expect(await bar.locator(".notifybar-window").textContent()).toBe("2:build");

      // ウィンドウ 1 を閉じると build は 1 番になる。帯を押すと build（今は 1 番）に移る
      tmux("kill-window", "-t", `${SESSION}:1`);
      tmux("select-window", "-t", `${SESSION}:0`);
      await page.locator("#notices .notifybar-body").click();
      await waitUntil("build に移る", () => tmux("display-message", "-p", "-t", SESSION, "#{window_index}:#{window_name}") === "1:build");
      expect(await bar.count()).toBe(0);

      // build でもう一度打ってから build を閉じ、別のウィンドウを開いておく。帯を押しても移らず、帯が消えるだけ
      tmux("send-keys", "-t", `${SESSION}:1`, `${BINARY} notify again`, "Enter");
      await waitUntil("帯が出る", async () => (await bar.count()) === 1);
      tmux("kill-window", "-t", `${SESSION}:1`);
      tmux("new-window", "-t", SESSION, "-n", "other");
      tmux("select-window", "-t", `${SESSION}:0`);
      await page.locator("#notices .notifybar-body").click();
      expect(await bar.count()).toBe(0);
      await new Promise((r) => setTimeout(r, 500));
      expect(tmux("display-message", "-p", "-t", SESSION, "#{window_index}")).toBe("0");
      expect(await page.locator("#toast").isVisible()).toBe(false);
    } finally {
      tmux("set-option", "-u", "-t", SESSION, "renumber-windows");
    }
  });
});

describe("通知（Web Push）", () => {
  it("設定画面の「通知」の行は、PC の Chromium（localhost）では押せるスイッチを切の位置で出す。iPhone の Safari のタブでは、押せないスイッチにホーム画面から開くよう理由を添える", async () => {
    await openSettings();
    const row = page.locator("#settings .settings-row", { hasText: "Notifications" });
    const sw = row.locator('button.settings-notify[role="switch"]');
    await waitUntil("押せるスイッチが出る", async () => (await sw.isVisible()) && (await sw.isEnabled()));
    expect(await sw.getAttribute("aria-checked")).toBe("false");
    expect(await row.locator("button").count()).toBe(1);
    await page.locator("#settings-close").click();

    const iphone = await browser.newContext({
      locale: "en-US",
      viewport: { width: 390, height: 760 },
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    });
    try {
      const p = await iphone.newPage();
      await login(p);
      await p.waitForFunction(() => document.querySelector(".term-row") !== null);
      await openSettings(p);
      const r = p.locator("#settings .settings-row", { hasText: "Notifications" });
      await waitUntil("理由が出る", async () => ((await r.locator(".settings-notify-state").textContent()) ?? "").includes("Home Screen"));
      const isw = r.locator('button.settings-notify[role="switch"]');
      expect(await isw.isVisible()).toBe(true);
      expect(await isw.isDisabled()).toBe(true);
      expect(await isw.getAttribute("aria-checked")).toBe("false");
    } finally {
      await iphone.close();
    }
  });

  it("Service Worker はログインなしでも取れる。通知を押して開いた URL（?window=…&windowId=…）なら、そのウィンドウに切り替えて URL から消す", async () => {
    const sw = await fetch(`${base}/sw.js`);
    expect(sw.status).toBe(200);
    expect(await sw.text()).toContain("notificationclick");

    tmux("new-window", "-t", SESSION, "-n", "build");
    const id = tmux("display-message", "-p", "-t", `${SESSION}:1`, "#{window_id}");
    tmux("select-window", "-t", `${SESSION}:0`);
    try {
      await page.goto(`${base}/?window=1&windowId=${encodeURIComponent(id)}`);
      await waitUntil("ウィンドウ 1 に移る", () => tmux("display-message", "-p", "-t", SESSION, "#{window_index}") === "1");
      expect(new URL(page.url()).search).toBe("");
    } finally {
      tmux("kill-window", "-t", `${SESSION}:1`);
      await openPage();
    }
  });

  it("通知の小さいアイコン（badge）は、透明な背景に形だけを白で描いた画像で、ログインなしでも取れる", async () => {
    const sw = await (await fetch(`${base}/sw.js`)).text();
    const src = /badge:\s*"([^"]+)"/.exec(sw)?.[1];
    expect(src).toBe("/icons/badge-96.png");
    const r = await fetch(`${base}${src}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");

    // 画素を読む：隅は透明、不透明な所は白、形はほどほどの広さ（全面を塗った四角ではない）
    const px = await page.evaluate(async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let opaque = 0;
      let notWhite = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        opaque++;
        if (Math.min(d[i], d[i + 1], d[i + 2]) < 240) notWhite++;
      }
      const at = (x: number, y: number) => d[(y * c.width + x) * 4 + 3];
      const w = c.width - 1;
      return { width: c.width, height: c.height, total: c.width * c.height, opaque, notWhite, corners: [at(0, 0), at(w, 0), at(0, w), at(w, w)] };
    }, `${base}${src}`);
    expect(px.width).toBe(96);
    expect(px.height).toBe(96);
    expect(px.corners).toEqual([0, 0, 0, 0]);
    expect(px.notWhite).toBe(0);
    expect(px.opaque).toBeGreaterThan(px.total * 0.05);
    expect(px.opaque).toBeLessThan(px.total * 0.5);
  });
});

describe("palmterm のクリップボード", () => {
  it("tmux の中のプログラムがコピーした文字を知らせ、押すとスマホのクリップボードに入れる。一覧からも使える", async () => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    await page.evaluate(() => navigator.clipboard.writeText(""));
    // OSC 52 で "from app\nline 2"（tmux の set-clipboard を on にしているのでバッファに入る）
    tmux("send-keys", "-t", SESSION, `printf '\\033]52;c;%s\\a' "$(printf 'from app\\nline 2' | base64)"`, "Enter");
    const bar = page.locator("#clipbar");
    await waitUntil("知らせが出る", async () => bar.isVisible());
    expect(await bar.textContent()).toContain("from app");
    await page.locator("#clipbar-copy").click();
    await waitUntil("スマホのクリップボードに入る", async () => (await page.evaluate(() => navigator.clipboard.readText())) === "from app\nline 2");
    expect(await bar.isHidden()).toBe(true);

    // 一覧：新しい順に並び、入力欄へ入れられ、2回押しで消せる
    tmux("set-buffer", "second");
    // ボタンで開くと、最初はクリップボードのタブ
    await page.locator("#copy").click();
    expect(await page.locator("#tab-clips").getAttribute("aria-selected")).toBe("true");
    const texts = () => page.$$eval("#clips .clip-text", (els) => els.map((e) => e.textContent));
    await waitUntil("一覧が出る", async () => (await texts()).length === 2);
    expect(await texts()).toEqual(["second", "from app\nline 2"]);
    expect(await page.locator("#copy-text").isHidden()).toBe(true);

    await page.locator("#clips li").nth(0).locator(".clip-delete").click();
    await page.locator("#clips li").nth(0).locator(".clip-delete").click();
    await waitUntil("消える", async () => (await texts()).length === 1);
    expect(tmux("list-buffers", "-F", "#{buffer_sample}")).toBe("from app\\nline 2");

    await page.locator("#line").fill("");
    await page.locator("#clips li").nth(0).locator(".clip-to-line").click();
    expect(await page.locator("#copymode").isHidden()).toBe(true);
    expect(await page.inputValue("#line")).toBe("from app\nline 2");

    // ボタンで開き直すと、最後に開いていたタブで開く
    await page.locator("#copy").click();
    await page.locator("#tab-history").click();
    expect(await page.locator("#clips").isHidden()).toBe(true);
    await page.locator("#copy-close").click();
    await page.locator("#copy").click();
    expect(await page.locator("#tab-history").getAttribute("aria-selected")).toBe("true");
    await page.locator("#copy-close").click();
    await page.locator("#line").fill("");
  });
});
