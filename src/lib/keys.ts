/** Somewhere the user types or picks a value, where a letter is not a shortcut. */
export const isTypingTarget = (target: EventTarget | null) => target instanceof HTMLElement
  && (target.isContentEditable || target.matches('textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"])'))
