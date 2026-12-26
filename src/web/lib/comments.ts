import { repoBasename } from "@/lib/format";

import type {
    CommentLineType,
    CommentMap,
    CommentSide,
    DiffComment,
    DiffPayload,
} from "@/lib/types";

/** Rail + glyph color keyed to the commented line, mirroring the diff's change bars. */
export const lineTypeAccent: Record<CommentLineType, { rail: string; text: string }> = {
    "change-addition": {
        rail: "bg-emerald-500/70",
        text: "text-emerald-600 dark:text-emerald-400",
    },
    "change-deletion": { rail: "bg-rose-500/70", text: "text-rose-600 dark:text-rose-400" },
    context: { rail: "bg-muted-foreground/30", text: "text-muted-foreground" },
    "context-expanded": { rail: "bg-muted-foreground/30", text: "text-muted-foreground" },
};

export function commentKey(loc: Pick<DiffComment, "filePath" | "side" | "lineNumber">): string {
    return `${loc.filePath}::${loc.side}::${loc.lineNumber}`;
}

export function commentsByKey(comments: DiffComment[]): Map<string, DiffComment[]> {
    const map = new Map<string, DiffComment[]>();
    for (const c of comments) {
        const k = commentKey(c);
        const existing = map.get(k);
        if (existing) existing.push(c);
        else map.set(k, [c]);
    }
    return map;
}

const EMPTY_COMMENT_LIST: DiffComment[] = [];

export function commentsForPath(comments: CommentMap, filePath: string): DiffComment[] {
    return Object.hasOwn(comments, filePath) ? comments[filePath] : EMPTY_COMMENT_LIST;
}

export function allCommentIds(comments: CommentMap, includeStale = false): string[] {
    const ids: string[] = [];
    for (const list of Object.values(comments)) {
        for (const c of list) {
            if (!includeStale && c.stale) continue;
            ids.push(c.id);
        }
    }
    return ids;
}

export function reconcileCommentSelection(
    selectedIds: Set<string>,
    knownIds: Set<string>,
    comments: CommentMap,
): Set<string> {
    const activeIds = allCommentIds(comments);
    const currentIds = new Set(allCommentIds(comments, true));
    const next = new Set([...selectedIds].filter((id) => currentIds.has(id)));
    for (const id of activeIds) {
        if (!knownIds.has(id)) next.add(id);
    }
    return next;
}

const EXT_TO_LANG: Record<string, string> = {
    ts: "ts",
    tsx: "tsx",
    js: "js",
    jsx: "jsx",
    mjs: "js",
    cjs: "js",
    json: "json",
    md: "md",
    css: "css",
    scss: "scss",
    html: "html",
    py: "py",
    rb: "rb",
    go: "go",
    rs: "rs",
    java: "java",
    kt: "kt",
    swift: "swift",
    c: "c",
    h: "c",
    cpp: "cpp",
    hpp: "cpp",
    cs: "cs",
    php: "php",
    sh: "sh",
    bash: "sh",
    zsh: "sh",
    yml: "yaml",
    yaml: "yaml",
    toml: "toml",
    sql: "sql",
};

function langFromPath(path: string): string {
    const base = path.split("/").pop() ?? "";
    const dot = base.lastIndexOf(".");
    if (dot < 0) return "";
    const extension = base.slice(dot + 1).toLowerCase();
    return Object.hasOwn(EXT_TO_LANG, extension) ? EXT_TO_LANG[extension] : "";
}

function sideLabel(side: CommentSide, lineType: DiffComment["lineType"]): string {
    if (lineType === "change-addition") return "added";
    if (lineType === "change-deletion") return "deleted";
    if (side === "deletions") return "context (old)";
    return "context";
}

export function formatCommentsForCopy(
    selectedIds: Set<string>,
    comments: CommentMap,
    payload: Pick<DiffPayload, "repoRoot" | "branch" | "head">,
): string {
    const repoName = repoBasename(payload.repoRoot);
    const head = payload.head ? payload.head.slice(0, 7) : "";

    const lines: string[] = [
        "# Code review comments",
        "",
        `Repo: ${repoName} · Branch: ${payload.branch}${head ? ` · HEAD: ${head}` : ""}`,
        `Generated: ${new Date().toISOString()}`,
        "",
    ];

    for (const [path, list] of Object.entries(comments)) {
        const items = list
            .filter((c) => selectedIds.has(c.id) && !c.stale)
            .sort((a, b) => a.lineNumber - b.lineNumber);
        if (items.length === 0) continue;
        lines.push(`## ${path}`, "");
        const lang = langFromPath(path);
        for (const c of items) {
            lines.push(`### Line ${c.lineNumber} (${sideLabel(c.side, c.lineType)})`, "");
            lines.push("```" + lang, c.lineText, "```", "");
            for (const para of c.body.split("\n")) {
                lines.push(`> ${para}`);
            }
            lines.push("");
        }
    }
    return lines.join("\n").trimEnd() + "\n";
}
