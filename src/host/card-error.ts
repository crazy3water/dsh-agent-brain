/**
 * The error a card operation raises.
 *
 * It carries a stable code so the IPC layer can hand a refusal to the model
 * or to the panel without parsing English.
 */
export class CardError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'CardError'
  }
}
