// iPhone・iPad では画面の端（ホームバーの裏）まで描き、ホームバーの分の余白（safe-area-inset-bottom）を下の段に付ける。
// iOS は viewport-fit=cover にしないと safe-area-inset-* が 0 のままで、ホーム画面のアプリでは下の段がホームバーに重なる。
// Android の Chromium 系では cover にするとキーボードの高さがずれて下の段が潜るので、iOS のときだけにする。

/** iPhone・iPad か。iPadOS の Safari は Mac を名乗るので、タッチの点数で見分ける。 */
export function isIOS(userAgent: string, maxTouchPoints: number): boolean {
  if (/\b(iPhone|iPad|iPod)\b/.test(userAgent)) return true;
  return /\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1;
}

/** viewport の meta の content に viewport-fit=cover を足す（もうあればそのまま）。 */
export function withViewportFitCover(content: string): string {
  if (/\bviewport-fit\s*=/.test(content)) return content;
  return content.trim() === "" ? "viewport-fit=cover" : `${content}, viewport-fit=cover`;
}
