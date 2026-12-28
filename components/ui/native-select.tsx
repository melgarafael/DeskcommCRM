import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * `<select>` nativo com a altura, a borda, o foco e a tipografia do `Input`
 * (`components/ui/input.tsx`): `h-10 min-h-11 … lg:min-h-0` e `text-base
 * md:text-sm` (o Safari do iPhone dá zoom em campo com fonte menor que 16px).
 *
 * A constante é exportada para quem precisa montar o `<select>` à mão (por
 * exemplo com `{...register()}`); prefira o componente.
 */
export const CLASSES_DO_SELECT_NATIVO = cn(
  "flex h-10 min-h-11 w-full rounded-sm border border-input bg-bg px-3 py-2 lg:min-h-0",
  "text-base text-text md:text-sm",
  "transition-[border-color,box-shadow] duration-fast ease-out",
  "hover:border-text-muted",
  "focus-visible:border-accent-500 focus-visible:ring-2 focus-visible:ring-accent-soft focus-visible:outline-hidden",
  "disabled:cursor-not-allowed disabled:opacity-55",
  "aria-[invalid=true]:border-error aria-[invalid=true]:focus-visible:ring-error-bg",
);

const NativeSelect = React.forwardRef<HTMLSelectElement, React.ComponentProps<"select">>(
  ({ className, ...props }, ref) => (
    <select ref={ref} className={cn(CLASSES_DO_SELECT_NATIVO, className)} {...props} />
  ),
);
NativeSelect.displayName = "NativeSelect";

export { NativeSelect };
