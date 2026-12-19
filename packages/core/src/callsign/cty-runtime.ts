import ctyCsvText from './cty-data.js';

/**
 * China station series that BigCTY does not list yet. All of B-block outside
 * Taiwan (BM-BQ, BU-BX) and BS7 is China's ITU allocation, but cty.csv only
 * names the long-established series (BA BD BG BH BI BJ BL BT BY BZ), so a call
 * such as BR5xx resolved to no entity at all. Keep in step with the station
 * types ChinaCallsignParser accepts.
 */
export const CHINA_SUPPLEMENTARY_SERIES = ['BB', 'BC', 'BE', 'BF', 'BK', 'BR'] as const;

/**
 * Adds the series above to China's row, with the same CQ/ITU overrides that
 * BigCTY gives BA for call areas 0 and 9. A series BigCTY already lists is
 * left alone, so a later data sync simply takes over.
 */
export function withChinaSeriesSupplement(csvText: string): string {
  // Rows are `primary prefix,entity name,DXCC code,…,aliases;`.
  return csvText.replace(/^([^,\r\n]*,China,318,[^\r\n]*?);/m, (line, body: string) => {
    const aliases = body.split(',').slice(9).join(',');
    const present = new Set(aliases.split(/\s+/).map(token => token.replace(/[([{<~].*$/, '')));
    const extra = CHINA_SUPPLEMENTARY_SERIES
      .filter(series => !present.has(series))
      .map(series => `${series} ${series}0(23)[42] ${series}9(23)[43]`);
    return extra.length ? `${body} ${extra.join(' ')};` : line;
  });
}

/** cty.csv as the runtime resolvers use it: BigCTY plus local supplements. */
export const runtimeCtyCsvText = withChinaSeriesSupplement(ctyCsvText);
