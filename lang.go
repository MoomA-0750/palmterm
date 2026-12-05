package main

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
)

// 画面や応答に出す言語。設定ファイルの language が "ja"・"en" ならそれ、"auto"（既定）なら、
// ブラウザへの応答はブラウザの言語（Accept-Language）、ログ・-help・通知の既定の文は PC の言語（LANG など）で選ぶ。
// 日本語でなければ英語。
type lang string

const (
	langJa lang = "ja"
	langEn lang = "en"
)

func (l lang) tr(ja, en string) string {
	if l == langJa {
		return ja
	}
	return en
}

// 設定ファイルの language（"auto"・"ja"・"en"）。
func configuredLanguage() string {
	if settings == nil {
		return "auto"
	}
	cfg, _ := settings.get()
	return cfg.Language
}

// 設定で言語を決めていれば、その言語と true。
func fixedLang(language string) (lang, bool) {
	switch language {
	case "ja":
		return langJa, true
	case "en":
		return langEn, true
	}
	return "", false
}

// PC の言語（LC_ALL・LC_MESSAGES・LANG の順に、最初に値のあるもの）。分からなければ英語。
func osLang() lang {
	for _, k := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if v := os.Getenv(k); v != "" {
			return tagLang(v)
		}
	}
	return langEn
}

// "ja"・"ja-JP"・"ja_JP.UTF-8" は日本語、ほかは英語。
func tagLang(tag string) lang {
	primary, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(tag)), "-")
	primary, _, _ = strings.Cut(primary, "_")
	if primary == "ja" {
		return langJa
	}
	return langEn
}

// Accept-Language のうち、いちばん好まれる言語（q が最も大きく、同じなら先のもの）。無ければ英語。
func acceptLang(header string) lang {
	best, bestQ := "", -1.0
	for _, part := range strings.Split(header, ",") {
		tag, params, _ := strings.Cut(part, ";")
		tag = strings.TrimSpace(tag)
		if tag == "" || tag == "*" {
			continue
		}
		q := 1.0
		if v, ok := strings.CutPrefix(strings.TrimSpace(params), "q="); ok {
			if f, err := strconv.ParseFloat(v, 64); err == nil {
				q = f
			}
		}
		if q > bestQ {
			best, bestQ = tag, q
		}
	}
	if best == "" || bestQ <= 0 {
		return langEn
	}
	return tagLang(best)
}

// PC の側に出す文（ログ・-help・通知の既定の文）の言語。
func serverLang() lang {
	if l, ok := fixedLang(configuredLanguage()); ok {
		return l
	}
	return osLang()
}

// ブラウザへの応答の言語。
func langOf(r *http.Request) lang {
	if l, ok := fixedLang(configuredLanguage()); ok {
		return l
	}
	return acceptLang(r.Header.Get("Accept-Language"))
}

// PC の側に出す文を、設定の言語（auto なら PC の言語）で選ぶ。ブラウザへの応答は langOf(r).tr を使う。
func tr(ja, en string) string {
	return serverLang().tr(ja, en)
}

// 両方の言語の文を持つエラー。応答に出すときに、相手の言語で選ぶ（lang.text）。
type i18nError struct{ ja, en string }

func (e *i18nError) Error() string    { return tr(e.ja, e.en) }
func (e *i18nError) in(l lang) string { return l.tr(e.ja, e.en) }

// 日本語と英語の書式から両方の文を作る。args の中の i18nArg は、それぞれの言語の方で埋める。
func errorf(ja, en string, args ...any) error {
	jaArgs, enArgs := make([]any, len(args)), make([]any, len(args))
	for i, a := range args {
		jaArgs[i], enArgs[i] = a, a
		if b, ok := a.(i18nArg); ok {
			jaArgs[i], enArgs[i] = b.ja, b.en
		}
	}
	return &i18nError{fmt.Sprintf(ja, jaArgs...), fmt.Sprintf(en, enArgs...)}
}

// errorf の引数のうち、言語で変わるもの。
type i18nArg struct{ ja, en string }

// 言語で選べるエラー。
type localized interface{ in(lang) string }

// エラーの文を l の言語で。言語で選べないエラーはそのまま。
func (l lang) text(err error) string {
	var m localized
	if errors.As(err, &m) {
		return m.in(l)
	}
	return err.Error()
}
