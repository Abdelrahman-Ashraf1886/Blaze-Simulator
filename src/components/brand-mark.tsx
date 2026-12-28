import icon from '@/assets/vinci-icon.svg?raw'
import wordmark from '@/assets/vinci.svg?raw'
import { cn } from '@/lib/utils'

/**
 * The official Vinci logo, inlined so its var(--color-*) fills follow the theme. The narrow
 * rail shows the app icon. Keep it upright: the blades show the quad-X motor directions, and
 * a quarter turn or a mirror image reverses them.
 */
export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span
      role="img"
      aria-label="Vinci"
      className={cn('block shrink-0 [&>svg]:h-full [&>svg]:w-auto', compact ? 'size-9' : 'h-8')}
      // Our own build-time artwork, never user content.
      dangerouslySetInnerHTML={{ __html: compact ? icon : wordmark }}
    />
  )
}
