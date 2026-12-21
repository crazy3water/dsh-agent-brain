/**
 * The plugin's strings.
 *
 * The dictionaries live in `locale/en.json` and `locale/zh.json` — the same
 * files the marketplace reads for the listing metadata. The browser half
 * picks one of them when the bundle loads, so a translation is a file edit
 * and never a code edit.
 */
import en from '../../locale/en.json'
import zh from '../../locale/zh.json'

/** A flat key → string dictionary. */
type Dictionary = Record<string, string>

/** The English dictionary. */
const EN = en as unknown as Dictionary

/** The Chinese dictionary. */
const ZH = zh as unknown as Dictionary

/**
 * Pick the dictionary for the current browser.
 *
 * A Chinese locale gets Chinese; everything else gets English. English is
 * also the fallback for keys a translation has not caught up with yet, so a
 * half-finished locale degrades to English instead of showing a raw key.
 *
 * @returns the dictionary in use.
 */
function pickDictionary(): Dictionary {
  const language =
    typeof navigator !== 'undefined' && typeof navigator.language === 'string'
      ? navigator.language.toLowerCase()
      : ''
  return language.startsWith('zh') ? { ...EN, ...ZH } : EN
}

/** The dictionary in use. */
const DICTIONARY = pickDictionary()

/**
 * Translate one key.
 *
 * @param key - the dictionary key.
 * @param vars - values for `{name}` placeholders.
 */
export function translate(key: string, vars: Record<string, string | number> = {}): string {
  const template = DICTIONARY[key] ?? EN[key] ?? key
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name]
    return value === undefined ? match : String(value)
  })
}

/**
 * Translate one key, falling back to a literal.
 *
 * Used where the key set is open — audit kinds come from the host and can
 * grow — so an unknown kind shows its own name instead of a raw key.
 *
 * @param key - the dictionary key.
 * @param fallback - what to show when the key is unknown.
 */
export function translateOr(key: string, fallback: string): string {
  const value = translate(key)
  return value === key ? fallback : value
}
