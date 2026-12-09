/** A URL match list option: one string or RegExp, or a list of them. */
export type UrlMatchers = string | RegExp | Array<string | RegExp>;

/** The option as a list, so one string or RegExp can be given on its own. */
export const toUrlList = (
  urls: UrlMatchers | undefined,
): Array<string | RegExp> | undefined =>
  typeof urls === 'string' || urls instanceof RegExp ? [urls] : urls;
