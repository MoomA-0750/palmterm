# palmterm

**English** | [日本語](README.ja.md)

A web terminal for driving **tmux from your phone**. It is built for the things that are painful in
xterm.js on a touch screen — selecting text, sending Ctrl/Alt, moving the cursor, scrolling — and
for working with TUIs such as vim, lazygit and Claude Code.

<p align="center"><img src="docs/screenshot.png" width="360" alt="palmterm on a phone: tmux window tabs, a key bar and a text box"></p>

- Rendering uses [wterm](https://github.com/vercel-labs/wterm), which draws the terminal as DOM, so the
  OS's native text selection works.
- The server is a single Go binary with the web UI embedded. Each browser gets its own tmux client
  attached to one tmux session, so you can pick up on your phone where you left off on your PC.

## Features

### Typing

- **Text box** (always shown at the bottom): edit with the OS keyboard — cursor movement, IME,
  predictions and voice input all work.
  - Enter inserts a newline. Send with the send button, Ctrl+Enter (⌘+Return on Mac/iPad), or the key bar's Ctrl
    followed by Enter. Multi-line text is sent as a bracketed paste, so Claude Code receives it as-is.
  - Backspace on an empty text box deletes in the terminal.
- **Direct input**: tap the terminal and type; every key goes straight to the terminal (for vim and TUIs).
- Whichever you typed in last receives Tab and images.

### Key bar

- Esc, Tab, Ctrl/Alt/Shift, arrows, Enter, ^C, ^D, Home/End, PgUp/PgDn and a few symbols by default.
  The keys and their order are configurable (see [Configuration](#configuration)).
- **Modifiers**: one tap applies the modifier to the next key (outlined); a quick double tap locks it
  (filled); tap again to release. They also apply to keys typed on the soft keyboard.
- Arrows and PgUp/PgDn repeat while held. Arrow keys follow the application cursor mode (DECCKM).
- Pressing the key bar never pops up the soft keyboard, and never closes it while it is open.

### tmux windows and panes

- **Window tabs** are always shown above the key bar: tap to switch, **+** opens a new window in the
  current directory, **×** closes one (tap twice to confirm), and tapping the current tab renames it
  (an empty name restores tmux's automatic name).
- **The green tmux button**, pinned to the right of the key bar, opens a panel to split panes, zoom,
  close a pane (tap twice), move between panes, enter tmux copy mode, send the prefix (Ctrl+B), and
  open Settings.
- **Settings** (from the panel) lists the text size, fonts, theme, hiding or showing the key bar, the
  logged-in devices, and the palmterm version. Close returns to the terminal.
  Picking Automatic, 日本語 or English in the Language row rewrites the `language` line of the config file and
  reloads the page (like the theme, the other lines are kept). Automatic (the default) follows each browser's language.
  The "List" button in its Devices row lists the logged-in devices: log this one out, or revoke another (both tap
  twice) — for example a lost phone, from a device you still have. Tap a device's name to give it one
  you will recognize ("work iPad"); clear it to go back to the automatic name.
- **Tap a pane** to select it.
- These actions run tmux commands on the server, so they work regardless of your prefix and key
  bindings, and with tmux's `mouse` option off.

### Scrolling and gestures

- **Swipe** vertically to scroll. palmterm checks the pane when the swipe starts:
  - a shell or Claude Code (no mouse, no alternate screen), or tmux copy mode: scrolls through tmux's
    history; scrolling back to the bottom leaves copy mode
  - apps that use the mouse (vim, lazygit, …): sends wheel events
  - full-screen apps without the mouse (less, …): sends ↑/↓
  - scrolling continues with momentum after you lift your finger
- A **mouse wheel or trackpad** scrolls the same way as a swipe.
- **Pinch** to change the font size (8–32px).

### Copy and paste

- **The clipboard button** opens a screen with palmterm's clipboard (below) and tmux's history, switched by
  tabs. It reopens on the tab you used last (the clipboard at first).
  - The **History** tab shows tmux's history (3000 lines) as plain text. Long-press to select, then
    “Copy selection” or “To input”.
- You can select terminal text by dragging with the mouse, or by long-pressing and dragging, even while
  the text box has focus (for Safari on iPad). While you select from a long-press, your finger does not scroll.
- To paste from the phone's clipboard, long-press the text box.
- **palmterm's clipboard**: text copied inside tmux (tmux copy mode, Claude Code, herdr and other programs
  that copy with OSC 52) stays on the server as tmux buffers, not just on the PC's clipboard.
  - When something is copied, a notice with **Copy to phone** appears at the top (for 15 seconds).
    Browsers only let a page write to the clipboard when you press something, so it waits for the tap.
  - The **Clipboard** tab (the clipboard button) lists recent copies, newest first, each with **Copy**,
    **To input** and **Delete** (press twice).
  - To catch copies from programs inside tmux, palmterm sets tmux's `set-clipboard` to `on` (tmux's default,
    `external`, drops them). Turn this off with `-capture-clipboard=false`.

### Images (for Claude Code)

- Pick photos with the image button, or paste images into the text box or the terminal. They are saved
  on the server (`~/.cache/palmterm/uploads` by default).
- Formats Claude Code cannot read (HEIC, AVIF, …) are converted to JPEG with ffmpeg.
- While you type in the text box, images appear as thumbnails above it (remove one with ×). Sending
  waits for the uploads, pastes each image path, then the text and Enter — Claude Code attaches them as
  `[Image #1]`, …. If an upload failed, nothing is sent and you are told why.
- While you type directly in the terminal, each path is pasted as soon as its upload finishes.

### Fonts

- palmterm serves JetBrains Mono and Symbols Nerd Font Mono, so Nerd Font icons work on phones.
- As in WezTerm, kitty and Ghostty, an icon followed by a space is drawn two cells wide; otherwise it
  fits in one cell. Powerline separators are stretched to fill their cell.
- `[font]` in the config file changes the terminal font ([below](#font)). Icons keep working with any font.

### Opening links on your phone

- When a program in tmux opens a browser — for example `gh auth login` — the link appears at the top of
  the palmterm page with an **Open** button, instead of a browser window opening on the PC.
- palmterm sets `BROWSER` in tmux's environment to its `palmterm-open` helper (new windows and panes pick
  it up). The link goes to the palmterm page that was used most recently; if no page is connected, it
  opens in the PC's browser as before. Only http and https links are passed. Turn this off with
  `-relay-browser=false`.

### Notifying your phone when something finishes

- Run `palmterm notify "build finished"` inside tmux, and every connected palmterm page shows a bar at the top
  with that text and the number and name of the window it was run in. The bar stays until you tap × or the
  bar itself; tapping the bar switches to that window. Without text it says "Done" (完了しました in Japanese).
- To be told even when the page is closed, open the tmux panel's **Settings** on that device, turn on the
  **Notifications** switch, and allow notifications. From then on, when palmterm is not on screen on that device (you
  switched to another app or turned the screen off), the message arrives as an OS notification (Web Push).
  Tapping it opens palmterm and switches to the window it was run in. Devices showing the page get only the bar.
  - Works only over HTTPS (e.g. `tailscale serve`) or on localhost. On iPhone and iPad it works only in palmterm
    opened from the Home Screen (iOS 16.4 or later). Otherwise the Notifications row says why
  - Turning the **Notifications** switch off, revoking the device in **Devices**, or `palmterm logout-all` stops notifications to that device
  - The signing key is kept in `~/.config/palmterm/vapid.pem` (if you delete it, a new one is made and each
    device has to turn notifications on again)
- If palmterm is not running, or neither a bar nor a notification reached any device, it says so on stderr but still exits with 0, so it never
  stops `make; palmterm notify` or a Claude Code hook. To be told when Claude Code stops, add something like
  `"Stop": [{"hooks": [{"type": "command", "command": "palmterm notify Claude Code stopped"}]}]` to `hooks` in
  `~/.claude/settings.json`.

### Other

- If the connection drops, the tmux session stays; reconnecting shows where you left off.
- The UI is available in English and Japanese. By default it follows the browser language (English unless it is Japanese).

## Requirements

- Linux (tested on Fedora) or another Unix with PTYs
- tmux 3.x
- Go 1.26+ and Node.js 22+ to build
- ffmpeg (optional; converts HEIC and other images for Claude Code)
- Chromium (only for the end-to-end tests)

## Getting started

```sh
git clone https://github.com/MoomA-0750/palmterm.git
cd palmterm
make          # builds the web UI and ./palmterm
./palmterm    # listens on 127.0.0.1:7681 and prints a login URL
```

Open the printed `http://127.0.0.1:7681/auth?token=…` URL: it shows a field for the device name and a
“Log in” button. Enter a name (or leave it empty for an automatic one such as “iPhone · Safari”) and press the
button; the browser then stays logged in. Login URLs are one-time: they stop working once used, and 5 minutes
after they were issued. Each run of `palmterm url` prints new login URLs of the running palmterm (including the
Tailscale one, if `tailscale serve` points to it) and a QR code you can scan with your phone.
palmterm attaches to the tmux session `main` (creating it if needed).

### From your phone

**Tailscale (recommended).** Keep palmterm on 127.0.0.1 and let Tailscale serve it over HTTPS inside
your tailnet:

```sh
tailscale serve --bg 7681
```

**Local network.** Also listen on the LAN over HTTPS:

```sh
./palmterm -lan :7682
```

palmterm listens on each of the PC's private LAN IPv4 addresses (and its Tailscale address) and prints
`https://<address>:7682/auth?token=…` for each. Give an address instead (`-lan 192.168.1.5:7682`) to
listen on that one only. It uses a self-signed certificate that it creates in `~/.config/palmterm/`
(recreated when a new IP address appears, keeping the old ones), so the browser warns you the first
time — choose “Advanced” and proceed. The LAN side uses HTTPS so the
token and cookie are not sent in clear text and copying to the phone's clipboard uses the browser's clipboard API.

**Add to Home Screen.** In Safari, Share → “Add to Home Screen” (in Chrome on Android, menu → “Add to Home
screen”) puts palmterm on the home screen; it opens full screen without the address bar. On iPhone/iPad the
home-screen palmterm may not share its login with Safari; it then shows a “Login URL” field. Run
`palmterm url` on the PC, copy the URL it prints, paste it there, and tap Next → Log in. On Android it opens
without the browser frame only over HTTPS with a valid certificate (Tailscale).

### Run as a service

palmterm comes with a systemd user service ([contrib/systemd/palmterm.service](contrib/systemd/palmterm.service)):

```sh
make install                                   # ~/.local/bin/palmterm and ~/.config/systemd/user/palmterm.service
echo 'PALMTERM_ARGS="-lan :7682"' > ~/.config/palmterm/env   # optional: extra options
systemctl --user enable --now palmterm
palmterm url                                   # login URLs and a QR code to scan with your phone
```

- To start it at boot without logging in, run `loginctl enable-linger $USER` once.
- If no tmux server is running, palmterm starts it outside the service (`systemd-run --user --scope`),
  so stopping or restarting the service keeps your tmux sessions.
- After updating, run `make install && systemctl --user restart palmterm`. `make uninstall` removes both files.

### Options

`palmterm url [-no-qr]` prints new one-time login URLs and a QR code; `palmterm logout-all` logs out every device of the
running palmterm and closes their open connections (e.g. after losing a phone); `palmterm open URL` hands a URL to the palmterm page
(see [Opening links on your phone](#opening-links-on-your-phone)); `palmterm notify [text]` shows a notification bar on the
palmterm pages (see [Notifying your phone when something finishes](#notifying-your-phone-when-something-finishes)).

| Flag | Default | |
|---|---|---|
| `-listen` | `127.0.0.1:7681` | address to listen on (HTTP) |
| `-lan` | off | also listen on this address over HTTPS for the local network, e.g. `:7682` |
| `-session` | `main` | tmux session to attach to |
| `-config` | `~/.config/palmterm/config.toml` | configuration file |
| `-upload-dir` | `~/.cache/palmterm/uploads` | where uploaded images are saved |
| `-relay-browser` | `true` | show links that programs in tmux open on the palmterm page (see above) |
| `-capture-clipboard` | `true` | set tmux's `set-clipboard` to `on` so copies from programs in tmux reach palmterm's clipboard (see above) |
| `-allow-origin` | | extra WebSocket origins (for the Vite dev server) |
| `-version` | | print the version (`palmterm <version>`) and exit |

## Configuration

`~/.config/palmterm/config.toml` sets the UI language, the key bar, the colors (theme) and the font. Reload the page to apply
changes; no restart is needed. [config.example.toml](config.example.toml) contains the default key bar,
so it is a good starting point.

```toml
version = 2            # config format version (defaults to 1; version 1 files still work)
language = "auto"      # "auto" (default: follow the browser / PC language), "ja" or "en"

[[keys]]
key = "esc"

[[keys]]
mod = "ctrl"           # sticky modifier

[[keys]]
key = "shift+tab"      # a key combination
label = "S-Tab"

[[keys]]
text = ":wq\r"         # sent as is
label = ":wq"
```

`version` is the config format version. A config file from a newer palmterm is read as far as this
palmterm understands it, and the page tells you so when it opens. Your settings live in
`~/.config/palmterm/`, so copying that folder gives you the same setup on another PC.

### Colors (theme)

`name` in `[theme]` picks a theme: a built-in one, or one of your own written under `[themes.NAME]`.
`[theme]` takes only `name`; writing colors there is reported as a mistake in the config file.

```toml
[theme]
name = "my-dark"       # a built-in theme (listed below) or your own

[themes.my-dark]
base = "solarized-dark" # the built-in theme to start from ("default" if omitted)
accent = "#ff5f87"      # button accent
# background = "#002b36" # terminal and page background
# foreground = "#839496" # terminal text
# cursor = "#93a1a1"
# red = "#dc322f"        # one of the 16 terminal colors
```

Built-in themes:

| name | Colors |
| --- | --- |
| `default` | The default dark colors (used when omitted) |
| `light` | Light colors |
| `solarized-dark`, `solarized-light` | Solarized dark and light |
| `rose-pine`, `rose-pine-moon`, `rose-pine-dawn` | Rosé Pine (dawn is light) |
| `catppuccin-latte`, `catppuccin-frappe`, `catppuccin-macchiato`, `catppuccin-mocha` | Catppuccin (latte is light) |

Your theme uses the colors of `base`, with only the colors you write replaced. The 16 colors are
`black` `red` `green` `yellow` `blue` `magenta` `cyan` `white` and their `bright_` versions
(`bright_black` … `bright_white`). Write colors as `#rrggbb` or `#rgb`. Mistakes in `[themes.NAME]`
are reported when the page opens: a mistyped color (such as `#12345`) falls back to the `base` color,
and unknown keys, an unknown `base` and a name that a built-in theme already uses are reported too
(the built-in theme wins). An unknown name in `[theme]` is reported and `default` is used.

You can also pick the theme on the page: "List" in the Theme row of Settings lists each theme with its
name and a color sample (the text color on the background, and the 16 terminal colors); your own themes are
listed after the built-in ones. Tap a row and the colors
change at once (the list stays open so you can compare them) and the `name` line under `[theme]` in the config file is rewritten (other lines, comments
and their order stay as they are; the file is created if missing). If the config file has a mistake and
cannot be read, it is left alone and the reason is shown.

### Font

`[font]` sets the terminal font. List fonts in order of preference in `stack`; each character is drawn with
the first font in the list that has it (for example, Latin letters from your own font and kanji it lacks from
a Japanese font).

```toml
[font]
stack = ["fonts/MyMono.woff2", "Noto Sans Mono CJK JP", "JetBrains Mono"]
```

- An entry ending in .ttf, .otf, .ttc, .woff or .woff2 is a font file; palmterm serves it. Relative paths start
  at `~/.config/palmterm/`, so copying the folder carries it to another PC. A file that cannot be used is
  skipped, and the reason is shown when the page opens.
- `"JetBrains Mono"` is the font built into palmterm.
- Anything else is the name of a font installed on the PC (as fc-list shows it); palmterm finds its file and
  serves it. If the PC has no such font, a font of the same name on the phone is used.
- Characters no font in the list has are drawn with JetBrains Mono.
- The version 1 way still works: `family = "Liberation Mono"` (a font on the PC, or else on the phone) and
  `file = "fonts/MyFont.ttf"` (a file served instead of looking up `family`). `stack` cannot be written
  together with `family` or `file`; that is reported as a mistake.
- You can also add font files from the phone: in Settings, tap List in the Fonts row → Upload and pick a .ttf,
  .otf, .woff or .woff2 (up to 32 MB). It is saved in `~/.config/palmterm/fonts/`. Tap Use in the list to
  switch the terminal to it at once. With `stack`, the list becomes just that font
  (`stack = ["fonts/NAME"]`); with the version 1 way, the `file` line (`file = "fonts/NAME"`) is rewritten.
  Other lines are left alone as with the theme. Use on "Default font" at the top removes the `stack` (or
  `file`) line. The same screen deletes saved fonts (tap twice).
- Besides added fonts (marked "Added"), the list shows the fonts installed on the PC (marked "PC", one row per
  font name) and the built-in JetBrains Mono (marked "Built-in"); type in the box above it to filter by name.
  Use on a PC or built-in font sets `[font]` to `stack = ["NAME"]` (the version 1 `family` and `file` lines are
  removed). The PC font list is shown only to logged-in devices, with names only and no file paths.
- The "Order" box above the list holds several fonts. Tap Add on a row to put it at the end, ↑ and ↓ to
  reorder, and Remove to take it out. Each change is applied at once and rewrites `[font]` `stack` in that
  order (the version 1 `family` and `file` lines are removed). Emptying the box removes the `stack` line and
  goes back to JetBrains Mono.
- Fonts are served only to logged-in devices, and only the font files in the list.
- Only the regular weight of each font is served, so the browser draws bold by thickening it. Nerd Font icons are always
  drawn with the icon font palmterm serves, whichever font you pick.

### Key bar

Each `[[keys]]` entry has exactly one of:

| | |
|---|---|
| `key` | a special key or a single character, optionally with modifiers joined by `+`. Special keys: `esc` `tab` `enter` `backspace` `delete` `insert` `up` `down` `left` `right` `home` `end` `pageup` `pagedown` `f1`–`f12` `space`. Modifiers: `ctrl`, `alt` (or `meta`), `shift`. Examples: `ctrl+c`, `alt+left`, `ctrl+space`, `ctrl++` |
| `mod` | `ctrl`, `alt` or `shift`: a sticky modifier button |
| `text` | text sent as is (TOML escapes such as `\r` and `\u001b` work) |

Optional fields: `label`, `icon` (`left` `right` `up` `down` `backspace` `enter` `close` `plus`
`splitH` `splitV` `maximize` `cycle` `panes` `textSmaller` `textLarger`) and `repeat`.
Keys appear left to right in the order written, and any `[[keys]]` entry replaces the whole default set.
Mistakes (unknown fields, keys or icons) are reported when the page opens; everything else still works.

## Security

Whoever logs in to palmterm gets **a shell on your machine**. Keep it private.

- Login tokens are one-time. A new one is issued at startup and by every `palmterm url`; it works for a
  single login and only within 5 minutes. They are kept in memory only, so restarting palmterm
  invalidates every unused one. The startup URL also ends up in logs such as the journal, but expires.
- Opening a login URL does not use up the token (so link previews in chat apps cannot consume it);
  pressing “Log in” on the page does.
- Logging in records the device (browser) and sets an HttpOnly, SameSite=Lax cookie valid for a
  year (Secure over HTTPS). The cookie holds a random per-device value, not the token; the server keeps
  only its hash, in `~/.config/palmterm/devices.json` (mode 0600). Every page, API call and the
  WebSocket require it, and the WebSocket also checks the Origin.
- Browsers send cookies to every port of the same host name, so other services you open on the same
  host (for example a dev server on another port of `127.0.0.1`) receive the cookie too. A leaked cookie
  cannot log in a new device and can be revoked on its own (revoking also closes that device's open
  connections).
- To log every device out at once, run `palmterm logout-all`.
- `~/.config/palmterm/token` (mode 0600, created on first run, fixed on startup if looser) is not used to
  log in; it is the key of the logged-in device records. Deleting it and restarting also logs every
  device out.
- By default palmterm only listens on 127.0.0.1. `-lan :7682` listens only on the PC's private
  (RFC 1918), link-local and Tailscale (100.64.0.0/10) IPv4 addresses, not on every interface; give an
  address to listen elsewhere. Do not expose palmterm to the internet.
- Uploaded files are served with `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`.

## Development

```sh
make dev    # Go server on 7681 and Vite on 5173; open the printed URL with 127.0.0.1:7681 replaced by localhost:5173
make test   # Go tests, web unit tests (vitest), end-to-end tests in Chromium (playwright-core)
```

- Tests that use tmux run their own tmux server (separate `TMUX_TMPDIR`, `/bin/sh`), so your own
  sessions are not touched. The end-to-end tests use `/usr/bin/chromium` (override with `CHROMIUM=…`).
- `cd web && npm run screenshot` regenerates `docs/screenshot.png` in the same isolated way.
- `tools/fit-nerd-symbols.py` rebuilds the icon fonts in `web/src/fonts/` from Symbols Nerd Font Mono.

## License

[MIT](LICENSE)

Third-party components: [wterm](https://github.com/vercel-labs/wterm) (Apache-2.0),
[JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) (OFL-1.1),
[Nerd Fonts](https://github.com/ryanoasis/nerd-fonts) symbols (MIT; see
`web/src/fonts/SymbolsNerdFont-LICENSE`), [coder/websocket](https://github.com/coder/websocket) (ISC),
[creack/pty](https://github.com/creack/pty) (MIT) and [BurntSushi/toml](https://github.com/BurntSushi/toml) (MIT).
