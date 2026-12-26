import { describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { makeTmpDir } from "../../test/helpers/tmpRepo";

import { CommentStore } from "./commentStore";

const repoId = "0123456789ab";
const repoRoot = "/tmp/example";

function comment(id: string, body = "Review this") {
    return {
        id,
        filePath: "a.txt",
        side: "additions" as const,
        lineNumber: 1,
        lineType: "change-addition" as const,
        lineText: "two",
        body,
        createdAt: 1,
        author: { kind: "agent" as const, name: "Codex" },
    };
}

describe("CommentStore", () => {
    test("persists comments and revisions across instances", async () => {
        const dir = await makeTmpDir();
        const first = new CommentStore(dir);
        expect((await first.get(repoId, repoRoot)).revision).toBe(0);
        await first.create(repoId, repoRoot, comment("c1"));

        const second = new CommentStore(dir);
        const saved = await second.get(repoId, repoRoot);
        expect(saved.revision).toBe(1);
        expect(saved.comments["a.txt"]?.[0]?.author).toEqual({ kind: "agent", name: "Codex" });
    });

    test("merges legacy comments by id and supplies user attribution", async () => {
        const store = new CommentStore(await makeTmpDir());
        const legacy = { ...comment("legacy"), author: undefined };
        await store.import(repoId, repoRoot, { "a.txt": [legacy] });
        await store.import(repoId, repoRoot, { "a.txt": [legacy] });
        const saved = await store.get(repoId, repoRoot);
        expect(saved.comments["a.txt"]).toHaveLength(1);
        expect(saved.comments["a.txt"]?.[0]?.author).toEqual({ kind: "user" });
    });

    test("ignores imported comments with unsupported line types", async () => {
        const store = new CommentStore(await makeTmpDir());
        const malformed = { ...comment("malformed"), lineType: "unexpected" };
        await store.import(repoId, repoRoot, { "a.txt": [malformed] } as never);
        expect((await store.get(repoId, repoRoot)).comments).toEqual({});
    });

    test("supports reserved object property names as file paths", async () => {
        const store = new CommentStore(await makeTmpDir());
        const special = { ...comment("special"), filePath: "__proto__" };
        const remaining = { ...comment("remaining"), filePath: "__proto__" };
        await store.create(repoId, repoRoot, special);
        await store.create(repoId, repoRoot, remaining);
        await store.delete(repoId, repoRoot, special.id);

        const saved = await store.get(repoId, repoRoot);
        expect(Object.hasOwn(saved.comments, "__proto__")).toBe(true);
        expect(saved.comments["__proto__"]).toEqual([remaining]);
    });

    test("imports valid comments by their own file path and skips malformed entries", async () => {
        const store = new CommentStore(await makeTmpDir());
        const imported = { ...comment("imported"), filePath: "right.txt" };
        await store.import(repoId, repoRoot, {
            "wrong.txt": [imported, null],
            "not-a-list": null,
        } as never);

        const saved = await store.get(repoId, repoRoot);
        expect(saved.comments["wrong.txt"]).toBeUndefined();
        expect(saved.comments["right.txt"]).toEqual([imported]);
    });

    test("serializes concurrent mutations without losing comments", async () => {
        const dir = await makeTmpDir();
        const a = new CommentStore(dir);
        const b = new CommentStore(dir);
        await Promise.all([
            a.create(repoId, repoRoot, comment("a")),
            b.create(repoId, repoRoot, comment("b")),
        ]);
        expect(Object.values((await a.get(repoId, repoRoot)).comments).flat()).toHaveLength(2);
    });

    test("rejects malformed comments before persistence", async () => {
        const store = new CommentStore(await makeTmpDir());
        await expect(
            store.create(repoId, repoRoot, { ...comment("malformed"), id: 42 } as never),
        ).rejects.toThrow("invalid comment");
        expect((await store.get(repoId, repoRoot)).comments).toEqual({});
    });

    const stored = (comments: unknown) =>
        JSON.stringify({ schemaVersion: 1, repoRoot, revision: 1, comments });

    test.each([
        ["corrupt data", "not json"],
        [
            "comments with unsupported line types",
            stored({ "a.txt": [{ ...comment("malformed"), lineType: "unexpected" }] }),
        ],
        [
            "comments stored under the wrong file path",
            stored({ "wrong.txt": [comment("mismatched")] }),
        ],
    ])("refuses persisted %s and leaves the file alone", async (_name, contents) => {
        const dir = await makeTmpDir();
        const file = path.join(dir, "reviews", `${repoId}.json`);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, contents);
        await expect(new CommentStore(dir).get(repoId, repoRoot)).rejects.toThrow(
            "cannot read stored comments",
        );
        expect(await readFile(file, "utf8")).toBe(contents);
    });
});
