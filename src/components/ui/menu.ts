export interface MenuItem {
  label?: string
  icon?: string
  /** An inline SVG in currentColor, drawn in the icon's place: a plugin's own icon. */
  svg?: string
  kbd?: string
  run?: () => void
  disabled?: boolean
  danger?: boolean
  /** Shows a check on the right, for toggles inside a menu. */
  checked?: boolean
  /** Render a divider instead of an item. */
  separator?: boolean
  /** Render a small section heading instead of an item. */
  heading?: boolean
  /**
   * The item opens another menu: an arrow at the row's right edge. A label
   * that ends in " ▸" is read the same way (and loses the character).
   */
  submenu?: boolean
  /** A tooltip saying more than the label. */
  hint?: string
}
