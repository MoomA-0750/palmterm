package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

// 設定ファイルの [font]。family に PC に入っているフォントの名前を書くと、そのファイルを探して画面に配る。
// file にフォントのファイルを書くと、そのファイルを配る（相対パスは設定ファイルのあるフォルダから数える）。
// stack（版 2 の書き方）には、ファイル・PC のフォントの名前・JetBrains Mono を優先する順に並べる。
// 画面は並びの先頭から順に、その文字を持つフォントで描く。stack は family・file と一緒には書けない。
// 配るのは /api/font の、ここで決めたファイルだけ。
type fontConfig struct {
	Family string   `toml:"family" json:"family,omitempty"`
	File   string   `toml:"file" json:"file,omitempty"`
	Stack  []string `toml:"stack" json:"stack,omitempty"`
}

// 組み込みのフォント（palmterm が配る。stack に書けば並びのその位置で使う）。
const builtinFont = "JetBrains Mono"

// 画面の font-family に並べる1つ。path があればそのファイルを配り、family はスマホ（か組み込み）のフォントの名前。
type fontItem struct {
	path   string
	family string
}

// 配るフォントと並び、使えなかったファイルの理由。
type fontChoice struct {
	items []fontItem
	err   error
}

// 配るファイル（並びの順）。/api/font?i= の番号はこの中の位置。
func (c fontChoice) served() []string {
	var paths []string
	for _, it := range c.items {
		if it.path != "" {
			paths = append(paths, it.path)
		}
	}
	return paths
}

var fontCache struct {
	mu     sync.Mutex
	key    string
	choice fontChoice
	at     time.Time
}

// 探し直すまでの時間。設定を変えたときはすぐ探し直す（フォントを入れたあとは、少し待つか設定ファイルを保存し直す）。
const fontCacheTTL = 30 * time.Second

// フォントのファイルとみなす拡張子（stack の項目がこれで終わればファイル、そうでなければフォントの名前）。
var fontFileExts = map[string]bool{".ttf": true, ".otf": true, ".ttc": true, ".woff": true, ".woff2": true}

// 設定の [font] から配るファイルと並びを決める。PC を探すのは時間がかかるので、同じ設定なら少しのあいだ覚えておく。
func chooseFont(f fontConfig, configPath string) fontChoice {
	if f.File == "" && f.Family == "" && len(f.Stack) == 0 {
		return fontChoice{}
	}
	key := f.Family + "\x00" + f.File + "\x00" + strings.Join(f.Stack, "\x01") + "\x00" + configPath
	fontCache.mu.Lock()
	defer fontCache.mu.Unlock()
	if fontCache.key == key && time.Since(fontCache.at) < fontCacheTTL {
		return fontCache.choice
	}
	var c fontChoice
	if f.Stack != nil {
		c = chooseFontStack(f.Stack, configPath)
	} else {
		if f.File != "" {
			// file を使えなければ、family はスマホのものだけ探す（PC では探さない）
			if path, err := fontFile(f.File, configPath); err != nil {
				c.err = err
			} else {
				c.items = append(c.items, fontItem{path: path})
			}
			if f.Family != "" {
				c.items = append(c.items, fontItem{family: f.Family})
			}
		} else {
			c.items = []fontItem{{path: findFont(f.Family, fontDirs()), family: f.Family}}
		}
	}
	fontCache.key, fontCache.choice, fontCache.at = key, c, time.Now()
	return c
}

// stack の並びを、配るファイルとスマホのフォントの名前の並びにする。使えないファイルは理由を残して飛ばす。
func chooseFontStack(stack []string, configPath string) fontChoice {
	var c fontChoice
	var errs []string
	for _, entry := range stack {
		entry = strings.TrimSpace(entry)
		switch {
		case entry == "":
		case fontFileExts[strings.ToLower(filepath.Ext(entry))]:
			if path, err := fontFile(entry, configPath); err != nil {
				errs = append(errs, err.Error())
			} else {
				c.items = append(c.items, fontItem{path: path})
			}
		case strings.EqualFold(entry, builtinFont):
			c.items = append(c.items, fontItem{family: builtinFont})
		default:
			// PC に無ければ配らず、スマホの同じ名前のフォントを使う
			c.items = append(c.items, fontItem{path: findFont(entry, fontDirs()), family: entry})
		}
	}
	if len(errs) > 0 {
		c.err = errors.New(strings.Join(errs, "; "))
	}
	return c
}

func forgetFont() {
	fontCache.mu.Lock()
	fontCache.key = ""
	fontCache.mu.Unlock()
}

// file に書いたパスを、フォントのファイルとして確かめる。
func fontFile(file, configPath string) (string, error) {
	path := file
	if rest, ok := strings.CutPrefix(file, "~/"); ok {
		if home, err := os.UserHomeDir(); err == nil {
			path = filepath.Join(home, rest)
		}
	} else if !filepath.IsAbs(file) {
		path = filepath.Join(filepath.Dir(configPath), file)
	}
	if _, err := fontFormat(path); err != nil {
		return "", err
	}
	return path, nil
}

// ファイルの先頭を見て、ブラウザが読めるフォントの形式を返す（Content-Type に使う）。
func fontFormat(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if info, err := f.Stat(); err == nil && info.IsDir() {
		return "", fmt.Errorf("%s: フォルダです / is a directory", path)
	}
	head := make([]byte, 4)
	if _, err := io.ReadFull(f, head); err != nil {
		return "", fmt.Errorf("%s: フォントのファイルではありません / not a font file", path)
	}
	switch string(head) {
	case "wOF2":
		return "font/woff2", nil
	case "wOFF":
		return "font/woff", nil
	case "OTTO":
		return "font/otf", nil
	case "ttcf":
		return "font/collection", nil
	case "\x00\x01\x00\x00", "true":
		return "font/ttf", nil
	}
	return "", fmt.Errorf("%s: フォントのファイルではありません / not a font file", path)
}

// フォントを探す場所。fontconfig の既定と、macOS のフォントの置き場所。
func fontDirs() []string {
	var dirs []string
	home, _ := os.UserHomeDir()
	data := os.Getenv("XDG_DATA_HOME")
	if data == "" && home != "" {
		data = filepath.Join(home, ".local", "share")
	}
	if data != "" {
		dirs = append(dirs, filepath.Join(data, "fonts"))
	}
	if home != "" {
		dirs = append(dirs, filepath.Join(home, ".fonts"))
	}
	sys := os.Getenv("XDG_DATA_DIRS")
	if sys == "" {
		sys = "/usr/local/share:/usr/share"
	}
	for _, d := range filepath.SplitList(sys) {
		if d != "" {
			dirs = append(dirs, filepath.Join(d, "fonts"))
		}
	}
	if runtime.GOOS == "darwin" {
		if home != "" {
			dirs = append(dirs, filepath.Join(home, "Library", "Fonts"))
		}
		dirs = append(dirs, "/Library/Fonts", "/System/Library/Fonts")
	}
	return dirs
}

// family の名前のフォントのファイルを探す（見つからなければ空）。普通の太さで斜体でないものを選ぶ。
// dirs の中を先に探し、無ければ fontconfig（fc-list）に訊く。
func findFont(family string, dirs []string) string {
	if best := bestFont(family, fontFilesIn(dirs)); best != "" {
		return best
	}
	return bestFont(family, fcList(":family="+fcEscape(family)))
}

// dirs の中の、名前を読めるフォントのファイル（.ttf・.otf・.ttc）。
func fontFilesIn(dirs []string) []string {
	var files []string
	for _, dir := range dirs {
		filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err == nil && !d.IsDir() && isSfntFile(path) {
				files = append(files, path)
			}
			return nil
		})
	}
	return files
}

func isSfntFile(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".ttf", ".otf", ".ttc":
		return true
	}
	return false
}

func fcEscape(s string) string {
	return strings.NewReplacer(`\`, `\\`, `-`, `\-`, `:`, `\:`, `,`, `\,`, `=`, `\=`).Replace(s)
}

// fontconfig が知っている、pattern（例 ":family=名前"。空なら全部）に合うフォントのファイル。
func fcList(pattern string) []string {
	args := []string{"--format", "%{file}\n"}
	if pattern != "" {
		args = append(args, pattern)
	}
	out, err := exec.Command("fc-list", args...).Output()
	if err != nil {
		return nil
	}
	var files []string
	for _, line := range strings.Split(string(out), "\n") {
		if line != "" {
			files = append(files, line)
		}
	}
	return files
}

var systemFontCache struct {
	mu    sync.Mutex
	key   string
	names []string
	at    time.Time
}

// PC に入っているフォントの名前（フォントごとに1つ。太さ違いはまとめる）。フォントの一覧の「PC」の行に出し、
// stack に書けば findFont で探して配る。ファイルのパスは返さない。組み込みの JetBrains Mono は除く。
func systemFonts() []string {
	dirs := fontDirs()
	key := strings.Join(dirs, "\x00")
	systemFontCache.mu.Lock()
	defer systemFontCache.mu.Unlock()
	if systemFontCache.key == key && time.Since(systemFontCache.at) < fontCacheTTL {
		return systemFontCache.names
	}
	byName := map[string]string{}
	seen := map[string]bool{}
	for _, path := range append(fontFilesIn(dirs), fcList("")...) {
		if seen[path] || !isSfntFile(path) {
			continue
		}
		seen[path] = true
		for _, family := range sfntFamilies(path) {
			k := strings.ToLower(family)
			if _, ok := byName[k]; !ok && family != "" && k != strings.ToLower(builtinFont) {
				byName[k] = family
			}
		}
	}
	names := make([]string, 0, len(byName))
	for _, n := range byName {
		names = append(names, n)
	}
	sort.Slice(names, func(i, j int) bool {
		a, b := strings.ToLower(names[i]), strings.ToLower(names[j])
		return a < b || a == b && names[i] < names[j]
	})
	systemFontCache.key, systemFontCache.names, systemFontCache.at = key, names, time.Now()
	return names
}

// 名前が PC のフォントにあれば、その書き方（大文字小文字）の名前。
func findSystemFont(name string) (string, bool) {
	for _, n := range systemFonts() {
		if strings.EqualFold(n, name) {
			return n, true
		}
	}
	return "", false
}

func bestFont(family string, files []string) string {
	best, bestScore := "", -1
	for _, path := range files {
		for _, n := range sfntNames(path) {
			if !strings.EqualFold(n.family, family) {
				continue
			}
			score := 0
			style := strings.ToLower(n.style)
			if style == "regular" || style == "book" || style == "normal" || style == "roman" {
				score += 4
			}
			if !strings.Contains(style, "bold") && !strings.Contains(style, "italic") && !strings.Contains(style, "oblique") {
				score += 2
			}
			if !strings.EqualFold(filepath.Ext(path), ".ttc") {
				score++ // 1つのフォントだけのファイルのほうが、ブラウザで確実に読める
			}
			if score > bestScore {
				best, bestScore = path, score
			}
		}
	}
	return best
}

type sfntName struct{ family, style string }

// TrueType・OpenType（とその集まり）のファイルから、フォントの名前と太さ・斜体の名前を読む。
// 名前は家族名（name ID 1・16）ごとに1つずつ返す。読めないファイルは空。
func sfntNames(path string) []sfntName {
	var names []sfntName
	for _, face := range sfntFaces(path) {
		names = append(names, face...)
	}
	return names
}

// ファイルの中のフォントごとの名前（.ttc なら複数）。
func sfntFaces(path string) [][]sfntName {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	head := make([]byte, 12)
	if _, err := f.ReadAt(head, 0); err != nil {
		return nil
	}
	offsets := []int64{0}
	if string(head[:4]) == "ttcf" {
		n := binary.BigEndian.Uint32(head[8:])
		if n > 64 {
			n = 64
		}
		buf := make([]byte, 4*n)
		if _, err := f.ReadAt(buf, 12); err != nil {
			return nil
		}
		offsets = offsets[:0]
		for i := range n {
			offsets = append(offsets, int64(binary.BigEndian.Uint32(buf[4*i:])))
		}
	}
	var faces [][]sfntName
	for _, off := range offsets {
		if names := sfntFontNames(f, off); len(names) > 0 {
			faces = append(faces, names)
		}
	}
	return faces
}

// ファイルの中のフォントごとの代表の名前（太さ違いをまとめた名前を、英語のものから選ぶ）。
func sfntFamilies(path string) []string {
	var families []string
	for _, face := range sfntFaces(path) {
		families = append(families, face[0].family)
	}
	return families
}

func sfntFontNames(f io.ReaderAt, off int64) []sfntName {
	head := make([]byte, 12)
	if _, err := f.ReadAt(head, off); err != nil {
		return nil
	}
	switch string(head[:4]) {
	case "\x00\x01\x00\x00", "true", "OTTO":
	default:
		return nil
	}
	numTables := int(binary.BigEndian.Uint16(head[4:]))
	dir := make([]byte, 16*numTables)
	if _, err := f.ReadAt(dir, off+12); err != nil {
		return nil
	}
	var table []byte
	for i := range numTables {
		rec := dir[16*i:]
		if string(rec[:4]) != "name" {
			continue
		}
		length := binary.BigEndian.Uint32(rec[12:])
		if length > 1<<20 {
			return nil
		}
		table = make([]byte, length)
		if _, err := f.ReadAt(table, int64(binary.BigEndian.Uint32(rec[8:]))); err != nil {
			return nil
		}
	}
	if len(table) < 6 {
		return nil
	}
	count := int(binary.BigEndian.Uint16(table[2:]))
	strOff := int(binary.BigEndian.Uint16(table[4:]))
	// 英語の名前を先に並べる（フォントの一覧には先頭の名前を出す）
	byID, other := map[uint16][]string{}, map[uint16][]string{}
	for i := range count {
		p := 6 + 12*i
		if p+12 > len(table) {
			break
		}
		rec := table[p:]
		platform, lang, id := binary.BigEndian.Uint16(rec), binary.BigEndian.Uint16(rec[4:]), binary.BigEndian.Uint16(rec[6:])
		length, at := int(binary.BigEndian.Uint16(rec[8:])), strOff+int(binary.BigEndian.Uint16(rec[10:]))
		if id != 1 && id != 2 && id != 16 && id != 17 || at+length > len(table) {
			continue
		}
		s := table[at : at+length]
		var text string
		switch platform {
		case 0, 3: // UTF-16BE
			u := make([]uint16, len(s)/2)
			for j := range u {
				u[j] = binary.BigEndian.Uint16(s[2*j:])
			}
			text = string(utf16.Decode(u))
		case 1: // Mac Roman（名前はほぼ ASCII）
			text = string(bytes.ToValidUTF8(s, nil))
		default:
			continue
		}
		if platform == 0 || platform == 1 && lang == 0 || platform == 3 && lang == 0x409 {
			byID[id] = append(byID[id], text)
		} else {
			other[id] = append(other[id], text)
		}
	}
	for id, texts := range other {
		byID[id] = append(byID[id], texts...)
	}
	// 新しいフォントは、太さ違いをまとめた名前（16・17）と、太さごとの名前（1・2）の両方を持つ。
	var names []sfntName
	for _, fam := range byID[16] {
		names = append(names, sfntName{family: fam, style: first(byID[17], byID[2])})
	}
	for _, fam := range byID[1] {
		names = append(names, sfntName{family: fam, style: first(byID[2])})
	}
	return names
}

func first(lists ...[]string) string {
	for _, l := range lists {
		if len(l) > 0 {
			return l[0]
		}
	}
	return ""
}

// 設定の [font] で決めたフォントのファイルを配る（ログインした端末だけ。requireAuth の内側に置く）。
// 配るのは並びにあるファイルだけで、選べるのは ?i= の番号（無ければ 0）だけ。URL の中身からほかのファイルを選ぶことはない。
func (s *server) handleFont(w http.ResponseWriter, r *http.Request) {
	cfg, _ := settings.get()
	paths := chooseFont(cfg.Font, settings.path).served()
	i := 0
	if v := r.URL.Query().Get("i"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		i = n
	}
	if i < 0 || i >= len(paths) {
		http.NotFound(w, r)
		return
	}
	path := paths[i]
	typ, err := fontFormat(path)
	if err != nil {
		forgetFont()
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(path)
	if err != nil {
		forgetFont()
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", typ)
	w.Header().Set("Cache-Control", "private, no-cache") // 更新時刻で確かめ直す（変わっていなければ 304）
	http.ServeContent(w, r, "", info.ModTime(), f)
}

// 画面に渡すフォントの並びの1つ。url は配るフォント、family はスマホ（か組み込み）のフォントの名前。
type fontFace struct {
	URL    string `json:"url,omitempty"`
	Family string `json:"family,omitempty"`
}

// URL に付ける版。パスも混ぜる（更新時刻とサイズが同じ別のファイルに切り替えたとき、
// 同じ URL になるとブラウザがキャッシュの前のフォントを使うため）。
func fontVersion(path string, info fs.FileInfo) uint64 {
	h := fnv.New64a()
	fmt.Fprintf(h, "%s\x00%d\x00%d", path, info.ModTime().UnixNano(), info.Size())
	return h.Sum64()
}

// 画面に渡すフォントの並び（[font] が無ければ空）。中身が変われば URL も変わるようにする。
// 配るファイルが消えていれば、その URL は渡さない。
func fontFaces(c fontChoice) []fontFace {
	var faces []fontFace
	i := 0
	for _, it := range c.items {
		face := fontFace{Family: it.family}
		if it.path != "" {
			if info, err := os.Stat(it.path); err == nil {
				face.URL = fmt.Sprintf("/api/font?i=%d&v=%x", i, fontVersion(it.path, info))
			}
			i++
		}
		if face != (fontFace{}) {
			faces = append(faces, face)
		}
	}
	return faces
}
