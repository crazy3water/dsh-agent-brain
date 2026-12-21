/**
 * The inject faces of the plugin's slot entries.
 *
 * The slot framework reads a hook declaration in two different shapes, and
 * mixing them up is silent:
 *
 * - a CHILD SLOT declaration (`children: { ... }`) takes hook FACTORIES —
 *   `(standard, hookContext) => hook`;
 * - an ENTRY's own inject face takes OBSERVABLE SOURCES — objects with
 *   `subscribe` and `getSnapshot`.
 *
 * An entry that hands a factory where a source belongs makes the framework
 * call `source.subscribe(...)` on a plain function. The entry then crashes on
 * its first render, the slot framework catches it and the sidebar pane stays
 * empty — with the reason visible only in the browser console.
 *
 * `assertInjectFace` refuses that shape before it reaches the framework.
 */
import type { SessionId } from '@deepseek-ai/dsh-session'
import { translate } from './i18n'

/** An observable the framework can bind a selector hook to. */
export interface ObservableSource<T> {
  subscribe(listener: () => void): () => void
  getSnapshot(): T
}

/** The shape an entry's inject face may take. */
export interface InjectFace {
  hooks?: Record<string, ObservableSource<unknown>>
  keyedHooks?: Record<string, ObservableSource<unknown>>
  [key: string]: unknown
}

/**
 * Refuse an inject face that would crash the entry it belongs to.
 *
 * @param face - the face the entry hands to the framework.
 * @param where - the entry's name, for the message.
 */
export function assertInjectFace(face: InjectFace, where: string): InjectFace {
  const compartments: Array<[string, Record<string, unknown> | undefined]> = [
    ['hooks', face.hooks],
    ['keyedHooks', face.keyedHooks],
  ]
  for (const [compartment, sources] of compartments) {
    if (!sources) continue
    for (const [name, source] of Object.entries(sources)) {
      const candidate = source as Partial<ObservableSource<unknown>>
      if (
        typeof candidate.subscribe !== 'function' ||
        typeof candidate.getSnapshot !== 'function'
      ) {
        throw new Error(
          `dsh-agent-brain: the ${where} inject face declares ${compartment}.${name}, ` +
            'which is not an observable source (subscribe + getSnapshot). ' +
            'A hook factory belongs in a child slot declaration, not in an entry face.',
        )
      }
    }
  }
  return face
}

/**
 * The inject face of the panel body.
 */
export function panelInjectFace(): InjectFace {
  return assertInjectFace({ t: translate }, 'panel')
}

/**
 * The inject face of the header button.
 */
export function headerInjectFace(open: (sessionId: SessionId) => void): InjectFace {
  return assertInjectFace({ t: translate, open }, 'header')
}
