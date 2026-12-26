import { getDiffPayloadForFiles } from "./git.js";
import { stampStale } from "./review.js";

import type { CommentSnapshot, DiffOptions, DiffPayload } from "./types.js";

export async function reviewSnapshot(
    repoRoot: string,
    snapshot: CommentSnapshot,
    options: DiffOptions,
): Promise<{ snapshot: CommentSnapshot; payload?: DiffPayload }> {
    const filePaths = Object.keys(snapshot.comments);
    if (!filePaths.length) return { snapshot };
    const payload = await getDiffPayloadForFiles(repoRoot, filePaths, options);
    if (!payload) throw new Error("not a git repository");
    return {
        snapshot: { ...snapshot, comments: stampStale(snapshot.comments, payload.files) },
        payload,
    };
}
