import { AgentBadge, CommentActions } from "@/components/CommentControls";
import { InlineCommentEditor } from "@/components/InlineCommentEditor";
import { lineTypeAccent } from "@/lib/comments";
import { formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useState } from "react";

import type { DiffComment } from "@/lib/types";

interface Props {
    comment: DiffComment;
    onEdit: (id: string, body: string) => void;
    onDelete: (id: string) => void;
    onFocusInSidebar: (id: string) => void;
    flash?: boolean;
}

export function commentIndicatorDomId(id: string): string {
    return `comment-line-${id}`;
}

export function CommentIndicator({ comment, onEdit, onDelete, onFocusInSidebar, flash }: Props) {
    const [editing, setEditing] = useState(false);

    return (
        <div
            id={commentIndicatorDomId(comment.id)}
            className={cn(
                "border-border/55 bg-muted/25 relative border-b py-2 pr-3 pl-4 transition-colors",
                flash && "bg-primary/10",
            )}
        >
            <span
                aria-hidden
                className={cn(
                    "absolute inset-y-0 left-0 w-[2px]",
                    lineTypeAccent[comment.lineType].rail,
                )}
            />
            {editing ? (
                <InlineCommentEditor
                    initialValue={comment.body}
                    onSave={(body) => {
                        onEdit(comment.id, body);
                        setEditing(false);
                    }}
                    onCancel={() => setEditing(false)}
                    minHeightClass="min-h-16"
                />
            ) : (
                <>
                    <p className="text-foreground/90 text-[12.5px] leading-relaxed whitespace-pre-wrap">
                        {comment.body}
                    </p>
                    <div className="mt-1.5 flex items-center gap-2">
                        <span className="text-muted-foreground/60 font-mono text-[10.5px] tabular-nums">
                            {formatRelativeTime(comment.createdAt)}
                        </span>
                        <AgentBadge author={comment.author} />
                        <button
                            type="button"
                            onClick={() => onFocusInSidebar(comment.id)}
                            className="text-muted-foreground/80 hover:text-foreground/90 font-sans text-[10.5px] underline-offset-2 transition-colors hover:underline"
                            title="Show in sidebar"
                        >
                            open in sidebar
                        </button>
                        <CommentActions
                            onEdit={() => setEditing(true)}
                            onDelete={() => onDelete(comment.id)}
                        />
                    </div>
                </>
            )}
        </div>
    );
}
