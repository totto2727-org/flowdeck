import type { ComponentProps, JSX } from 'react'

import { cn } from '@/core/worker/frontend/feature/lib/utils'

export const CardDescription = ({ className, ...props }: ComponentProps<'div'>): JSX.Element => (
  <div data-slot='card-description' className={cn('text-sm text-muted-foreground', className)} {...props} />
)
