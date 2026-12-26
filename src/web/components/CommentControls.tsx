import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Pencil, Trash2 } from "lucide-react";

import type { DiffComment } from "@/lib/types";

export function AgentBadge({ author }: Pick<DiffComment, "author">) {
    if (author?.kind !== "agent") return null;
    return (
        <Badge variant="secondary" className="px-1 py-0 text-[9.5px] font-normal">
            {author.name ?? "Agent"}
        </Badge>
    );
}

interface CommentActionsProps {
    /** Leave out for outdated comments, which can't be edited. */
    onEdit?: () => void;
    onDelete: () => void;
}

export function CommentActions({ onEdit, onDelete }: CommentActionsProps) {
    return (
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
            {onEdit ? (
                <Button
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground/70 hover:text-foreground size-6"
                    onClick={onEdit}
                    title="Edit comment"
                >
                    <Pencil className="size-3" />
                </Button>
            ) : null}
            <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground/70 hover:bg-destructive hover:text-destructive-foreground size-6"
                onClick={onDelete}
                title="Delete comment"
            >
                <Trash2 className="size-3" />
            </Button>
        </div>
    );
}
