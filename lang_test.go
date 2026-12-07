package main

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Accept-Language のうち、いちばん好まれる言語が日本語なら日本語、ほかは英語。無い・読めないときは英語。
func TestAcceptLanguagePicksThePreferredOne(t *testing.T) {
	cases := map[string]lang{
		"":                             langEn,
		"ja":                           langJa,
		"ja-JP,en;q=0.8":               langJa,
		"en-US,en;q=0.9,ja;q=0.8":      langEn,
		"fr-FR,ja;q=0.9":               langEn,
		"en;q=0.5,ja;q=0.9":            langJa,
		"*":                            langEn,
		"JA-jp":                        langJa,
		"zh-CN, ja;q=0.7, en;q=0.3":    langEn,
		" ja ; q=1 , en ; q=0.1":       langJa,
		"jav":                          langEn, // ジャワ語は日本語ではない
		"ja;q=0":                       langEn,
		"en-GB;q=0.2, ja-JP;q=0.2, en": langEn,
	}
	for header, want := range cases {
		if got := acceptLang(header); got != want {
			t.Errorf("acceptLang(%q) = %q, want %q", header, got, want)
		}
	}
}

// PC の言語は LC_ALL・LC_MESSAGES・LANG の順に、最初に値のあるもので決める。
func TestOSLanguage(t *testing.T) {
	t.Setenv("LC_ALL", "")
	t.Setenv("LC_MESSAGES", "")
	t.Setenv("LANG", "")
	if osLang() != langEn {
		t.Error("何も無ければ英語")
	}
	t.Setenv("LANG", "ja_JP.UTF-8")
	if osLang() != langJa {
		t.Error("LANG=ja_JP.UTF-8 なら日本語")
	}
	t.Setenv("LC_MESSAGES", "C")
	if osLang() != langEn {
		t.Error("LC_MESSAGES が LANG より先")
	}
	t.Setenv("LC_ALL", "ja_JP.UTF-8")
	if osLang() != langJa {
		t.Error("LC_ALL がいちばん先")
	}
}

// 設定の language が auto（既定）なら、ブラウザへの応答はブラウザの言語。ja・en なら、ブラウザによらずその言語。
func TestResponsesFollowTheBrowserLanguageWhenAuto(t *testing.T) {
	s := newTestServer(t)
	c := login(t, s, "iPhone")
	nothing := func(accept string) string {
		r := httptest.NewRequest("POST", "/api/config/appearance", strings.NewReader("{}"))
		r.AddCookie(c)
		if accept != "" {
			r.Header.Set("Accept-Language", accept)
		}
		w := httptest.NewRecorder()
		s.routes().ServeHTTP(w, r)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("code=%d", w.Code)
		}
		return strings.TrimSpace(w.Body.String())
	}
	if got := nothing("ja-JP,en;q=0.5"); got != "変更する項目がありません" {
		t.Errorf("auto・日本語のブラウザ: %q", got)
	}
	if got := nothing("en-US"); got != "Nothing to change" {
		t.Errorf("auto・英語のブラウザ: %q", got)
	}
	if got := nothing(""); got != "Nothing to change" {
		t.Errorf("auto・言語なし: %q", got)
	}
	writeConfig(t, `language = "ja"`)
	if got := nothing("en-US"); got != "変更する項目がありません" {
		t.Errorf("ja・英語のブラウザ: %q", got)
	}
	writeConfig(t, `language = "en"`)
	if got := nothing("ja"); got != "Nothing to change" {
		t.Errorf("en・日本語のブラウザ: %q", got)
	}

	// ログイン用のページも同じ。
	writeConfig(t, `language = "auto"`)
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("Accept-Language", "ja")
	w := httptest.NewRecorder()
	s.routes().ServeHTTP(w, r)
	if body := w.Body.String(); !strings.Contains(body, `<html lang="ja">`) || !strings.Contains(body, "palmterm にログイン") {
		t.Errorf("ログインのページ: %s", body)
	}
}

// 下の関数の中で作ったエラーも、応答では相手の言語で出す。
func TestHelperErrorsAreShownInTheRequestLanguage(t *testing.T) {
	err := errorf("%s が1行の文字列ではないため", "%s is not a one-line string", i18nArg{"[theme] の name", "[theme] name"})
	if got := langJa.text(err); got != "[theme] の name が1行の文字列ではないため" {
		t.Errorf("ja: %q", got)
	}
	if got := langEn.text(err); got != "[theme] name is not a one-line string" {
		t.Errorf("en: %q", got)
	}
	if got := langJa.text(&httpError{http.StatusNotFound, errorf("そのフォントはありません", "No such font")}); got != "そのフォントはありません" {
		t.Errorf("httpError: %q", got)
	}
}

// 文の無い通知の「完了しました」は、auto なら通知を有効にした端末のブラウザの言語、ja・en ならその言語。
func TestPushDefaultBodyFollowsLanguage(t *testing.T) {
	r := newPushReceiver(t)
	s := newTestServer(t)
	enablePush(t, s, r)
	_, phone := loginDevice(t, s, "iPhone Safari/1")

	// 通知を有効にしたリクエストの Accept-Language を覚える。
	c := login(t, s, "iPad Safari/1")
	sub := r.subscription("/ipad")
	body := `{"endpoint":"` + sub.Endpoint + `","keys":{"p256dh":"` + sub.P256dh + `","auth":"` + sub.Auth + `"}}`
	req := httptest.NewRequest("POST", "/api/push/subscribe", strings.NewReader(body))
	req.AddCookie(c)
	req.Header.Set("Accept-Language", "ja-JP")
	w := httptest.NewRecorder()
	s.routes().ServeHTTP(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("subscribe: %d %s", w.Code, w.Body.String())
	}
	en := r.subscription("/phone")
	en.Lang = "en"
	s.devices.setPush(phone, &en)

	bodies := func() map[string]bool {
		out := map[string]bool{}
		for _, p := range r.received() {
			out[p.Body] = true
		}
		return out
	}
	s.pushNotify(context.Background(), newPushPayload(map[string]any{"text": ""}), nil)
	if got := bodies(); len(r.received()) != 2 || !got["完了しました"] || !got["Done"] {
		t.Fatalf("auto: %+v", r.received())
	}
	writeConfig(t, `language = "en"`)
	s.pushNotify(context.Background(), newPushPayload(map[string]any{"text": ""}), nil)
	if got := r.received()[2:]; len(got) != 2 || got[0].Body != "Done" || got[1].Body != "Done" {
		t.Fatalf("en: %+v", got)
	}
}

// palmterm url・notify・logout-all が端末に出す文も PC の言語。
func TestCLIMessagesFollowTheOSLanguage(t *testing.T) {
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("LC_MESSAGES", "")
	for _, c := range []struct{ locale, want string }{
		{"ja_JP.UTF-8", "palmterm が起動してい"},
		{"en_US.UTF-8", "is not running"},
	} {
		t.Setenv("LC_ALL", c.locale)
		var url, notify, out, logout bytes.Buffer
		runURL(&url, nil)
		runNotify(&notify, []string{"x"})
		runLogoutAll(&out, &logout, nil)
		for name, got := range map[string]string{"url": url.String(), "notify": notify.String(), "logout-all": logout.String()} {
			if !strings.Contains(got, c.want) {
				t.Errorf("%s（%s）: %q", name, c.locale, got)
			}
		}
	}
}
