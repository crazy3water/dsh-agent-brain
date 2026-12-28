/**
 * The panel styles and the composer pill.
 *
 * They are injected once into the document head and use the harness' own CSS
 * variables — the `--dsw-alias-*` design tokens — so the plugin follows the
 * active theme, light or dark, without knowing anything about it.
 */

const STYLE_ID = 'dsh-agent-brain-styles'

const STYLES = `
.dsh-br-root {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  min-height: 0;
  overflow: auto;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  color: var(--dsw-alias-label-primary);
}
.dsh-br-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.dsh-br-button {
  padding: 4px 9px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
}
.dsh-br-button:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-br-button:focus-visible {
  outline: 1px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-br-button.primary {
  border-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}
.dsh-br-button.primary:hover {
  background: var(--dsw-alias-interactive-bg-hover-accent);
}
.dsh-br-button.danger {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-br-button.danger:hover {
  background: var(--dsw-alias-interactive-bg-hover-danger);
}
.dsh-br-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.dsh-br-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dsh-br-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-card-fill);
}
.dsh-br-card:hover {
  background: var(--dsw-alias-card-fill-hover);
}
.dsh-br-card-head {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
}
.dsh-br-title {
  font-weight: 600;
  flex: 1 1 auto;
  word-break: break-word;
  color: var(--dsw-alias-label-primary);
}
.dsh-br-badge {
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  font-size: 10px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.dsh-br-badge.on {
  border-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}
.dsh-br-description {
  color: var(--dsw-alias-label-secondary);
  word-break: break-word;
}
.dsh-br-path {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  color: var(--dsw-alias-label-tertiary);
  word-break: break-all;
}
.dsh-br-session {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: baseline;
}
.dsh-br-link {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-state-business-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  word-break: break-word;
}
.dsh-br-link:hover {
  text-decoration: underline;
}
.dsh-br-link:focus-visible {
  outline: 1px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dsh-br-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}
.dsh-br-chip {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
}
.dsh-br-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.dsh-br-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dsh-br-field input,
.dsh-br-field textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 5px 8px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
}
.dsh-br-field input:focus,
.dsh-br-field textarea:focus {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
}
.dsh-br-field textarea {
  min-height: 14em;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  line-height: 1.5;
}
.dsh-br-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dsh-br-hint {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 1.5;
}
.dsh-br-error {
  color: var(--dsw-alias-state-error-primary);
  white-space: pre-wrap;
}
.dsh-br-warn {
  color: var(--dsw-alias-state-warn-primary);
  font-size: 10px;
  line-height: 1.5;
}
.dsh-br-empty {
  color: var(--dsw-alias-label-tertiary);
  padding: 12px 4px;
  text-align: center;
}
.dsh-br-notice {
  padding: 5px 8px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
  font-size: 11px;
}
.dsh-br-audit {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
}
.dsh-br-audit-row {
  display: flex;
  gap: 6px;
  align-items: baseline;
}
.dsh-br-audit-kind {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.dsh-br-audit-detail {
  flex: 1 1 auto;
  color: var(--dsw-alias-label-tertiary);
  word-break: break-all;
}
.dsh-br-headerButton {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-xs);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.dsh-br-headerButton:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dsh-br-pill-anchor {
  display: inline-flex;
  min-width: 0;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}
.dsh-br-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  max-width: 100%;
  padding: 1px 8px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-variant-numeric: tabular-nums;
  line-height: inherit;
  white-space: nowrap;
  cursor: pointer;
}
.dsh-br-pill:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}
.dsh-br-pill.bound {
  color: var(--dsw-alias-label-secondary);
}
.dsh-br-pill-icon {
  width: 14px;
  height: 14px;
  flex: none;
}
.dsh-br-pill-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
`

/**
 * Install the stylesheet once.
 */
export function installStyles(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ID)) return
  const element = document.createElement('style')
  element.id = STYLE_ID
  element.textContent = STYLES
  document.head?.appendChild(element)
}
