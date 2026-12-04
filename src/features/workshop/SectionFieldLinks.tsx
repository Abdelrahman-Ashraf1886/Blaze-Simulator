/** Existing field links focus an element by ID. While the section is closed, focus its summary first. */
export function SectionFieldLinks({ ids }: { ids: readonly string[] }) {
  return ids.map((id) => (
    <span key={id} id={id} tabIndex={-1} className="sr-only" onFocus={(e) => {
      e.currentTarget.closest('header')?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
      requestAnimationFrame(() => {
        const field = document.getElementById(id)
        if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) {
          field.scrollIntoView({ block: 'center' })
          field.focus()
        }
      })
    }} />
  ))
}
