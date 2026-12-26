import { describe, expect, it } from "bun:test";

import {
    allCommentIds,
    commentKey,
    commentsForPath,
    commentsByKey,
    formatCommentsForCopy,
    reconcileCommentSelection,
} from "@/lib/comments";

import type { CommentMap, DiffComment } from "@/lib/types";

function makeComment(overrides: Partial<DiffComment> = {}): DiffComment {
    return {
        id: "c1",
        filePath: "x.ts",
        side: "additions",
        lineNumber: 2,
        lineType: "change-addition",
        lineText: "B-changed",
        body: "note",
        createdAt: 0,
        ...overrides,
    };
}

describe("commentsForPath", () => {
    it("treats inherited object properties as absent file paths", () => {
        expect(commentsForPath({}, "__proto__")).toEqual([]);
        expect(commentsForPath({}, "constructor")).toEqual([]);
    });

    it("returns an own __proto__ comment bucket", () => {
        const list = [makeComment({ filePath: "__proto__" })];
        const comments = Object.fromEntries([["__proto__", list]]);
        expect(commentsForPath(comments, "__proto__")).toBe(list);
    });
});

describe("commentsByKey", () => {
    it("groups comments on the same line preserving order", () => {
        const first = makeComment({ id: "c1" });
        const second = makeComment({ id: "c2" });
        const other = makeComment({ id: "c3", lineNumber: 4 });
        const otherFile = makeComment({ id: "c4", filePath: "y.ts" });
        const map = commentsByKey([first, second, other, otherFile]);
        expect(map.size).toBe(3);
        expect(map.get(commentKey(first))!.map((c) => c.id)).toEqual(["c1", "c2"]);
        expect(map.get(commentKey(other))!.map((c) => c.id)).toEqual(["c3"]);
    });
});

describe("allCommentIds", () => {
    const comments: CommentMap = {
        "x.ts": [makeComment({ id: "c1" }), makeComment({ id: "c2", stale: true })],
        "y.ts": [makeComment({ id: "c3", filePath: "y.ts" })],
    };

    it("skips stale comments by default", () => {
        expect(allCommentIds(comments).sort()).toEqual(["c1", "c3"]);
    });

    it("includes stale comments when asked", () => {
        expect(allCommentIds(comments, true).sort()).toEqual(["c1", "c2", "c3"]);
    });
});

describe("reconcileCommentSelection", () => {
    it("keeps manual deselection, selects new comments, and drops removed ids", () => {
        const before = {
            "x.ts": [
                makeComment({ id: "kept" }),
                makeComment({ id: "deselected" }),
                makeComment({ id: "removed" }),
            ],
        };
        const after = {
            "x.ts": [
                makeComment({ id: "kept" }),
                makeComment({ id: "deselected" }),
                makeComment({ id: "new" }),
            ],
        };
        const result = reconcileCommentSelection(
            new Set(["kept", "removed"]),
            new Set(allCommentIds(before, true)),
            after,
        );
        expect([...result]).toEqual(["kept", "new"]);
    });
});

describe("formatCommentsForCopy", () => {
    const payload = { repoRoot: "/Users/x/repo", branch: "main", head: "abc1234def" };

    it("names the repo, branch and short HEAD", () => {
        const text = formatCommentsForCopy(new Set(["c1"]), { "x.ts": [makeComment()] }, payload);
        expect(text).toContain("Repo: repo · Branch: main · HEAD: abc1234\n");
    });

    it("sorts comments by line number within a file", () => {
        const comments: CommentMap = {
            "x.ts": [
                makeComment({ id: "c1", lineNumber: 9, lineText: "later" }),
                makeComment({ id: "c2", lineNumber: 3, lineText: "earlier" }),
            ],
        };
        const text = formatCommentsForCopy(new Set(["c1", "c2"]), comments, payload);
        expect(text.indexOf("### Line 3")).toBeLessThan(text.indexOf("### Line 9"));
    });

    it("excludes stale comments even when selected", () => {
        const comments: CommentMap = {
            "x.ts": [
                makeComment({ id: "c1", body: "outdated", stale: true }),
                makeComment({ id: "c2", body: "current" }),
            ],
        };
        const text = formatCommentsForCopy(new Set(["c1", "c2"]), comments, payload);
        expect(text).toContain("> current");
        expect(text).not.toContain("outdated");
    });

    it("fences the line with the language from the extension", () => {
        const comments: CommentMap = { "x.ts": [makeComment()] };
        expect(formatCommentsForCopy(new Set(["c1"]), comments, payload)).toContain(
            "```ts\nB-changed\n```",
        );
    });

    it("uses a bare fence for unknown extensions", () => {
        const comments: CommentMap = {
            "notes.xyz": [makeComment({ filePath: "notes.xyz" })],
        };
        expect(formatCommentsForCopy(new Set(["c1"]), comments, payload)).toContain(
            "```\nB-changed\n```",
        );
    });

    it("uses a bare fence for extensions inherited from Object.prototype", () => {
        const comments: CommentMap = {
            "notes.constructor": [makeComment({ filePath: "notes.constructor" })],
        };
        expect(formatCommentsForCopy(new Set(["c1"]), comments, payload)).toContain(
            "```\nB-changed\n```",
        );
    });

    it("blockquotes each body line", () => {
        const comments: CommentMap = {
            "x.ts": [makeComment({ body: "first line\nsecond line" })],
        };
        const text = formatCommentsForCopy(new Set(["c1"]), comments, payload);
        expect(text).toContain("> first line\n> second line");
    });

    it("labels lines by their type and side", () => {
        const comments: CommentMap = {
            "x.ts": [
                makeComment({ id: "c1", lineNumber: 1, lineType: "change-addition" }),
                makeComment({ id: "c2", lineNumber: 2, lineType: "change-deletion" }),
                makeComment({ id: "c3", lineNumber: 3, lineType: "context", side: "deletions" }),
                makeComment({ id: "c4", lineNumber: 4, lineType: "context", side: "additions" }),
            ],
        };
        const text = formatCommentsForCopy(new Set(["c1", "c2", "c3", "c4"]), comments, payload);
        expect(text).toContain("### Line 1 (added)");
        expect(text).toContain("### Line 2 (deleted)");
        expect(text).toContain("### Line 3 (context (old))");
        expect(text).toContain("### Line 4 (context)");
    });
});
