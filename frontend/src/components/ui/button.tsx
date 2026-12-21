import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-display font-semibold transition-all duration-150 cursor-pointer disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184]',
  {
    variants: {
      variant: {
        default:
          'bg-[#08482D] dark:bg-[#2E8B57] text-white shadow-[0_10px_24px_-12px_rgba(8,72,45,0.52)] dark:shadow-[0_10px_24px_-10px_rgba(46,139,87,0.48),inset_0_1px_0_rgba(255,255,255,0.16)] hover:bg-[#063822] dark:hover:bg-[#369D63]',
        secondary:
          'bg-[#DAE7C7] dark:bg-[#363D45] text-[#08482D] dark:text-[#8FE09F] hover:bg-[#cde0b4] dark:hover:bg-[#294434]',
        outline:
          'border border-[#D6E1C8] dark:border-white/[0.1] bg-white/95 dark:bg-[#262A2F] text-[#101410] dark:text-[#F4F6F4] hover:bg-white dark:hover:bg-[#31363D] hover:text-[#08482D] dark:hover:text-[#8FE09F] shadow-[0_6px_18px_-10px_rgba(8,72,45,0.16)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]',
        warmOutline:
          'border border-[#D6E1C8] dark:border-white/[0.1] bg-white dark:bg-[#262A2F] text-[#08482D] dark:text-[#8FE09F] hover:bg-[#EAF2DF] dark:hover:bg-[#31363D] hover:border-[#BFD3A7] dark:hover:border-[#6DD184]/40',
        ghost:
          'text-[#101410] dark:text-[#F4F6F4] hover:bg-[#EAF2DF] dark:hover:bg-[#343A42] hover:text-[#08482D] dark:hover:text-[#8FE09F]',
        storeAdd:
          'border border-[#08482D] dark:border-[#6DD184]/45 bg-[#F5F8EF] dark:bg-[#223A2C]/80 text-[#08482D] dark:text-[#8FE09F] hover:bg-[#08482D] dark:hover:bg-[#2E8B57] hover:text-white dark:hover:text-white dark:hover:border-[#6DD184]/60',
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
