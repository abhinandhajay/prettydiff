import { cn } from "@/lib/utils";
import * as ResizablePrimitive from "react-resizable-panels";

import type * as React from "react";

const ResizablePanelGroup = ResizablePrimitive.Group;

const ResizablePanel = ResizablePrimitive.Panel;

const ResizableHandle = ({
    withHandle,
    className,
    ...props
}: React.ComponentProps<typeof ResizablePrimitive.Separator> & {
    withHandle?: boolean;
}) => (
    <ResizablePrimitive.Separator
        className={cn(
            "group focus-visible:ring-ring relative z-20 flex items-center justify-center bg-transparent focus-visible:ring-1 focus-visible:ring-offset-1 focus-visible:outline-none",
            "after:absolute after:inset-y-0 after:left-1/2 after:w-3 after:-translate-x-1/2",
            withHandle ? "w-2" : "pointer-events-none w-0",
            className,
        )}
        {...props}
    >
        {withHandle ? (
            <div className="bg-sidebar-border group-hover:bg-ring/70 group-data-[separator=drag]:bg-ring z-10 h-8 w-0.5 rounded-full opacity-70 transition-[height,width,background-color,opacity] duration-150 group-hover:h-10 group-hover:w-1 group-hover:opacity-100 group-data-[separator=drag]:h-12 group-data-[separator=drag]:w-1 group-data-[separator=drag]:opacity-100" />
        ) : null}
    </ResizablePrimitive.Separator>
);

export { ResizableHandle, ResizablePanel, ResizablePanelGroup };
