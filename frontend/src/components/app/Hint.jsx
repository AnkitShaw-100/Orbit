import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * A label that appears as soon as you hover (or focus) an icon-only control.
 *
 * The browser's own `title` tooltip waits a second or more and does not show
 * at all on keyboard focus, which is no help for a toolbar of unlabeled icons.
 * Pass the control itself as `children`; it keeps its own props and must still
 * carry an `aria-label`, since the tooltip is a visual aid, not its name.
 */
export default function Hint({ label, side = "top", disabled = false, children }) {
  if (disabled) return children;

  return (
    <TooltipProvider delay={120}>
      <Tooltip>
        <TooltipTrigger render={children} />
        <TooltipContent side={side}>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
