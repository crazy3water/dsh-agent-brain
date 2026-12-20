/**
 * The plugin's own glyphs.
 *
 * The harness ships icon primitives in a package this plugin deliberately does
 * not depend on, so the brain is drawn here: a head outline with a small node
 * tree inside it — the "cortex" made visible, and still legible at 14px.
 */

/** Props of the brain glyph. */
export interface BrainIconProps {
  /** Extra class name for the caller to style. */
  className?: string
  /** Edge length in pixels. */
  size?: number
}

/**
 * The brain glyph.
 *
 * @param props - size and class name.
 * @returns the SVG element.
 */
export function BrainIcon(props: BrainIconProps): JSX.Element {
  const size = props.size ?? 14
  return (
    <svg
      className={props.className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M8 14.4c-3.05 0-5.4-2.2-5.4-5.1S4.95 4.2 8 4.2s5.4 2.2 5.4 5.1S11.05 14.4 8 14.4Z"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      <path
        d="M8 11.9V7.7M8 9.1 6.3 8.2M8 9.1l1.7-1.4"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
      <circle cx="6.3" cy="8.2" r="0.95" fill="currentColor" />
      <circle cx="9.7" cy="7.7" r="0.95" fill="currentColor" />
      <circle cx="8" cy="11.9" r="0.95" fill="currentColor" />
    </svg>
  )
}
