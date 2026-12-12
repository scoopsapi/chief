// Whether a saved "Your trading" reading may be shown: small on purpose, so the page can import it.

/** The version of the trading wording (behavior.ts, yourTrading.ts). A reading saved under an older one is never shown
 * beside the new wording: the agent reads again on the next open or visit, and the page says a reading is on its way. */
export const TRADING_VERSION = 4;

export const tradingIsCurrent = (t: { v?: number } | null | undefined): boolean => !!t && t.v === TRADING_VERSION;
