import type { ComponentProps, JSX } from 'react'

import { cn } from '@/core/worker/frontend/feature/lib/utils'

export const CardContent = ({ className, ...props }: ComponentProps<'div'>): JSX.Element => (
  <div data-slot='card-content' className={cn('px-(--card-spacing)', className)} {...props} />
)
