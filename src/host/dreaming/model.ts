/**
 * Asking a model one question, without opening a session.
 *
 * The second layer of dreaming needs a model, and it must not cost a
 * conversation. A session would put a 3 a.m. brainstorm in the user's list,
 * with a title, and they would have to read it to find out what their brain
 * did overnight. So the call goes through the harness's own model service
 * instead: one request, one answer, no session, nothing in the list.
 *
 * The import of the harness types is type-only on purpose. A plugin that is
 * installed in a profile cannot resolve `@deepseek-ai/*` packages at
 * runtime — they live in the harness, not next to the plugin — so every such
 * import has to be erased by the bundler.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'

/** Which model the dream talks to. */
export interface DreamModelConfig {
  /** The provider route to use. Defaults to the first route that is registered. */
  provider?: string
  /** The model to use. There is no default: a brain that spends money has to say so. */
  model: string
  /** How many tokens the answer may take. Defaults to 2000. */
  maxTokens?: number
  /** How free the answer may be. Defaults to 0, because a dream is not a conversation. */
  temperature?: number
}

/** What one question cost. */
export interface DreamModelAnswer {
  /** The text the model answered. */
  text: string
  /** The provider route that answered. */
  provider: string
  /** The model that answered. */
  model: string
}

/** How many tokens an answer may take. */
export const DEFAULT_DREAM_MAX_TOKENS = 2000

/**
 * Ask the model one question.
 *
 * The question is a system instruction and a user message; the answer is
 * text. Nothing else happens: no tools, no session, no projection.
 */
export async function askDreamModel(
  ctx: Context,
  config: DreamModelConfig,
  prompt: { system: string; user: string },
): Promise<DreamModelAnswer> {
  const llm = ctx.llm
  if (!llm) {
    throw new Error('the harness has no model service, so the brain cannot dream with a model')
  }

  const provider = config.provider ?? llm.listProviders()[0]?.id
  if (!provider) {
    throw new Error('no model provider is registered, so the brain cannot dream with a model')
  }

  const options: GenerateOptions = {
    provider,
    model: config.model,
    system: prompt.system,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt.user }] }],
    maxTokens: config.maxTokens ?? DEFAULT_DREAM_MAX_TOKENS,
    temperature: config.temperature ?? 0,
  }

  const text = await collectText(llm.stream(options))
  if (!text.trim()) {
    throw new Error('the model answered with nothing')
  }
  return { text, provider, model: config.model }
}

/**
 * Read the text out of a chunk stream.
 *
 * The stream is the harness's own vocabulary: deltas carry the text as it
 * arrives, and a block that ends carries the whole thing for the adapters
 * that do not stream. The deltas win when both are there, because they are
 * what the model actually said.
 */
async function collectText(stream: AsyncIterable<StreamChunk>): Promise<string> {
  const deltas = new Map<number, string>()
  const blocks = new Map<number, string>()
  let failure: string | undefined

  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') {
      deltas.set(chunk.index, (deltas.get(chunk.index) ?? '') + chunk.text)
      continue
    }
    if (chunk.type === 'block-end') {
      const block = chunk.block
      if (block && block.type === 'text') blocks.set(chunk.index, block.text)
      continue
    }
    if (chunk.type === 'finish' && chunk.reason.kind === 'error') {
      failure = chunk.reason.failure.message
    }
  }

  if (failure) throw new Error(`the model call failed: ${failure}`)

  if (deltas.size > 0) {
    return [...deltas.keys()].sort((left, right) => left - right).map((key) => deltas.get(key) ?? '').join('')
  }
  return [...blocks.keys()].sort((left, right) => left - right).map((key) => blocks.get(key) ?? '').join('')
}
