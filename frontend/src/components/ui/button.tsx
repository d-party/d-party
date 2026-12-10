import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@d-party/ui";

/**
 * ボタン。見た目は `globals.css` の `.btn`（主 `.btn-pri` = 赤い地 `#d4142a` に白 · 副 `.btn-sec` = 枠だけ ·
 * 54px。`size="sm"` は 44px）。`<a>` や `<Link>` にするときは `asChild`、class だけ欲しいときは
 * `className="btn btn-pri"` と直接書いてもよい。主ボタンは 1 画面に 1 つ。
 */
const buttonVariants = cva(
  "disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "btn btn-pri",
        secondary: "btn btn-sec",
        outline: "btn btn-sec",
        destructive:
          "btn bg-destructive text-destructive-foreground hover:bg-destructive/90",
        ghost:
          "inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] px-3 text-sm font-medium text-[#d4d4d8] transition-colors hover:bg-white/6 hover:text-white",
        link: "more",
      },
      size: {
        default: "",
        sm: "btn-sm",
        lg: "",
        icon: "size-11 min-h-0 p-0",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ButtonProps): React.JSX.Element {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
