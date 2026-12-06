import { Button as ButtonPrimitive } from '@base-ui/react/button'
import type { VariantProps } from 'class-variance-authority'
import type { JSX } from 'react'

import { cn } from '@/core/worker/frontend/feature/lib/utils'

import { buttonVariants } from './button-variants.ts'

export const Button = ({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>): JSX.Element => {
  const attributes = {
    className: cn(buttonVariants({ className, size, variant })),
    'data-slot': 'button',
    ...props,
  }
  return <ButtonPrimitive {...attributes} />
}
