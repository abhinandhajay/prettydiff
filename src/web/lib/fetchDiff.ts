import type { DiffPayload } from "./types";

export interface FetchDiffOptions {
    target: "working-tree" | "branch";
    targetRef?: string | null;
    includeWorkingTree?: boolean;
    repoId?: string;
}

export class FetchDiffError extends Error {
    status: number;

    constructor(status: number) {
        super(`fetch /api/diff failed: ${status}`);
        this.status = status;
    }
}

/** Names a diff. /api/diff and /api/comments must get the same one, or comments show as stale. */
export function diffQuery(options: FetchDiffOptions): string {
    const params = new URLSearchParams({ target: options.target });
    if (options.repoId) params.set("repo", options.repoId);
    if (options.target === "branch" && options.targetRef) {
        params.set("targetRef", options.targetRef);
        params.set("includeWorkingTree", options.includeWorkingTree === false ? "0" : "1");
    }
    return params.toString();
}

export async function fetchDiff(options: FetchDiffOptions): Promise<DiffPayload> {
    const fixture = new URLSearchParams(window.location.search).get("fixture");
    const fixtureParam = fixture ? `&fixture=${encodeURIComponent(fixture)}` : "";
    const r = await fetch(`/api/diff?${diffQuery(options)}${fixtureParam}`);
    if (!r.ok) {
        throw new FetchDiffError(r.status);
    }
    return r.json();
}
