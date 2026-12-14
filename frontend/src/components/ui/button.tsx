import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-display font-semibold transition-all duration-150 cursor-pointer disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D]',
  {
    variants: {
      variant: {
        default:
          'bg-[#08482D] text-white shadow-[0_10px_24px_-12px_rgba(8,72,45,0.52)] hover:bg-[#063822]',
        secondary:
          'bg-[#DAE7C7] text-[#08482D] hover:bg-[#cde0b4]',
        outline:
          'border border-[#D6E1C8] bg-white/95 text-[#101410] hover:bg-white hover:text-[#08482D] shadow-[0_6px_18px_-10px_rgba(8,72,45,0.16)]',
        warmOutline:
          'border border-[#D6E1C8] bg-white text-[#08482D] hover:bg-[#EAF2DF] hover:border-[#BFD3A7]',
        ghost:
          'text-[#101410] hover:bg-[#EAF2DF] hover:text-[#08482D]',
        storeAdd:
          'border border-[#08482D] bg-[#F5F8EF] text-[#08482D] hover:bg-[#08482D] hover:text-white',
      },
      size: {
        default: 'h-10 px-5 py-2',
        sm: 'h-9 px-4 py-1.5 text-[13px] rounded-full',
        lg: 'h-12 px-7 text-[15px]',
        pill: 'h-10 px-4 py-2 rounded-full',
        pillLg: 'h-12 px-7 py-3 rounded-full text-sm sm:text-[15.5px]',
        icon: 'h-9 w-9 rounded-full',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        ref={ref}
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';

export { buttonVariants };
