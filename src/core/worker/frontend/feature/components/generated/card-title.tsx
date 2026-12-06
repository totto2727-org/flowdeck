import type { ComponentProps, JSX } from 'react'

import { cn } from '@/core/worker/frontend/feature/lib/utils'

export const CardTitle = ({ className, ...props }: ComponentProps<'div'>): JSX.Element => (
  <div
    data-slot='card-title'
    className={cn('font-heading text-base leading-snug font-medium group-data-[size=sm]/card:text-sm', className)}
    {...props}
  />
)
