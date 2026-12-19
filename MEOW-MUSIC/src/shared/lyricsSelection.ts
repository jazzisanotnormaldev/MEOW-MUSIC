
export type RankedLyrics<TLine> = {
  lines: TLine[]
  estimated?: boolean
}

export const pickBestLyrics = <TLine, TResult extends RankedLyrics<TLine>>(
  results: Array<TResult | null | undefined>
): TResult | null => {
  let best: TResult | null = null
  let bestScore = -1

  for (const result of results) {
    if (!result || !Array.isArray(result.lines)) continue
    if (result.lines.length <= 1) continue

    const score =
      (result.estimated === true ? 0 : 100_000) +
      Math.min(result.lines.length, 1_000)
    if (score > bestScore) {
      bestScore = score
      best = result
    }
  }

  return best
}
