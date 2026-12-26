import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import path from "node:path";

import {
    cleanupDir,
    commitFile,
    makeRepo,
    makeTmpDir,
    runGit,
    writeRepoFile,
} from "../../test/helpers/tmpRepo";

import {
    getDiffFile,
    getDiffPayload,
    getDiffPayloadForFiles,
    getRepoRoot,
    readWorkingTreeFile,
} from "./git.js";
import { createValidatedComment } from "./review.js";

import type { ParsedFile } from "./types.js";

setDefaultTimeout(15_000);

const dirs: string[] = [];

async function trackedRepo(): Promise<string> {
    const dir = await makeRepo();
    dirs.push(dir);
    return dir;
}

afterAll(async () => {
    await Promise.all(dirs.map((d) => cleanupDir(d)));
});

function fileByPath(files: ParsedFile[], p: string): ParsedFile {
    const file = files.find((f) => f.path === p);
    if (!file) throw new Error(`file ${p} not in payload: ${files.map((f) => f.path).join(", ")}`);
    return file;
}

describe("getRepoRoot", () => {
    test("returns the root from a subdirectory", async () => {
        const repo = await trackedRepo();
        const sub = path.join(repo, "nested", "deeper");
        await mkdir(sub, { recursive: true });
        expect(await getRepoRoot(sub)).toBe(repo);
    });
});

describe("Git-quoted paths", () => {
    const names = [
        "café.txt",
        "tab\tname.txt",
        'quote".txt',
        "back\\slash.txt",
        "line\nname.txt",
        "control\x07\b\f\r\v.txt",
        "apostrophe'.txt",
        "trailing space ",
        'ends"',
        "ends'",
        "literal\\303.txt",
    ];

    test("quoted paths survive no-hunk, binary, added, deleted, and committed diffs", async () => {
        const repo = await trackedRepo();
        const name = 'café\t"\\.txt';
        await commitFile(repo, name, "old\n");
        await runGit(repo, "mv", "--", name, `renamed-${name}`);
        expect(await getDiffFile(repo, `renamed-${name}`)).toMatchObject({
            oldPath: name,
            status: "renamed",
            skipped: { reason: "no-hunks" },
        });
        await runGit(repo, "commit", "-am", "rename");
        await runGit(repo, "rm", "--", `renamed-${name}`);
        expect(await getDiffFile(repo, `renamed-${name}`)).toMatchObject({
            status: "deleted",
            oldContents: "old\n",
            newContents: "",
        });
        await writeRepoFile(repo, name, "new\n");
        await runGit(repo, "add", "--", name);
        expect(await getDiffFile(repo, name)).toMatchObject({
            status: "added",
            newContents: "new\n",
        });
        await runGit(repo, "commit", "-am", "replace");
        expect(
            await getDiffFile(repo, name, {
                target: "branch",
                targetRef: "HEAD~1",
                includeWorkingTree: false,
            }),
        ).toMatchObject({ path: name, newContents: "new\n" });
        await writeRepoFile(repo, name, new Uint8Array([0, 1, 2]));
        expect(await getDiffFile(repo, name)).toMatchObject({
            path: name,
            skipped: { reason: "binary" },
        });
        await runGit(repo, "config", "core.quotePath", "false");
        expect(await getDiffFile(repo, name)).toMatchObject({
            path: name,
            skipped: { reason: "binary" },
        });
    });

    for (const name of names) {
        test(`round-trips ${JSON.stringify(name)} through tracked, untracked, and rename lookups`, async () => {
            const repo = await trackedRepo();
            await runGit(repo, "config", "core.quotePath", "true");
            await commitFile(repo, name, "one\ntwo\nthree\nfour\nfive\n");
            await writeRepoFile(repo, name, "one\nchanged\nthree\nfour\nfive\n");
            const file = fileByPath((await getDiffPayload(repo))!.files, name);
            expect(file.status).toBe("modified");
            expect(file.oldContents).toBe("one\ntwo\nthree\nfour\nfive\n");
            expect(file.newContents).toBe("one\nchanged\nthree\nfour\nfive\n");
            expect(await getDiffFile(repo, name)).toEqual(file);

            const renamed = `new-${name}`;
            await runGit(repo, "mv", "--", name, renamed);
            const rename = await getDiffFile(repo, renamed);
            expect(rename).toMatchObject({
                path: renamed,
                oldPath: name,
                status: "renamed",
                oldContents: file.oldContents,
                newContents: file.newContents,
            });
            expect((await getDiffPayloadForFiles(repo, [name]))!.files).toEqual([rename!]);
            const comment = createValidatedComment(rename, {
                filePath: renamed,
                side: "deletions",
                lineNumber: 2,
                body: "review",
                author: { kind: "agent" },
            });
            expect(comment.lineText).toBe("two");

            const untrackedName = `untracked-${name}`;
            await writeRepoFile(repo, untrackedName, "untracked\n");
            expect(await getDiffFile(repo, untrackedName)).toMatchObject({
                path: untrackedName,
                status: "untracked",
                oldContents: "",
                newContents: "untracked\n",
            });
        });
    }
});

describe("getDiffPayload — working tree", () => {
    test("empty unborn repo produces an empty working-tree payload", async () => {
        const repo = await trackedRepo();
        const payload = await getDiffPayload(repo);
        expect(payload).toEqual(
            expect.objectContaining({ head: "", target: "working-tree", files: [] }),
        );
    });

    test.each(["sha1", "sha256"])(
        "unborn %s repo includes staged and untracked files in full and comment lookups",
        async (objectFormat) => {
            const repo = await makeTmpDir();
            dirs.push(repo);
            await runGit(repo, "init", "-b", "main", `--object-format=${objectFormat}`);
            await writeRepoFile(repo, "staged.txt", "staged\n");
            await runGit(repo, "add", "staged.txt");
            await writeRepoFile(repo, "staged.txt", "staged\nworking tree edit\n");
            await writeRepoFile(repo, "a.txt", "untracked\n");

            const payload = await getDiffPayload(repo);
            expect(payload!.head).toBe("");
            expect(payload!.files.map((file) => file.path).sort()).toEqual(["a.txt", "staged.txt"]);
            for (const [filePath, status, contents] of [
                ["staged.txt", "added", "staged\nworking tree edit\n"],
                ["a.txt", "untracked", "untracked\n"],
            ]) {
                const expected = fileByPath(payload!.files, filePath);
                expect(expected).toEqual(
                    expect.objectContaining({ status, oldContents: "", newContents: contents }),
                );
                expect(expected.rawPatch).toContain(`+${contents.trim().split("\n").join("\n+")}`);
                const single = await getDiffFile(repo, filePath);
                const filtered = (await getDiffPayloadForFiles(repo, [filePath]))!.files;
                expect(filtered).toHaveLength(1);
                for (const file of [single, filtered[0]]) expect(file).toEqual(expected);
            }
            expect(await getDiffFile(repo, "missing.txt")).toBeUndefined();
            expect((await getDiffPayloadForFiles(repo, []))!.files).toEqual([]);

            expect(payload!.branch).toBe("main");
            expect(payload!.branches).toEqual([{ name: "main", current: true }]);
            const branch = await getDiffPayload(repo, { target: "branch", targetRef: "main" });
            expect(branch!.files.map((file) => file.path).sort()).toEqual(["a.txt", "staged.txt"]);
            const committedOnly = await getDiffPayload(repo, {
                target: "branch",
                targetRef: "main",
                includeWorkingTree: false,
            });
            expect(committedOnly!.files).toEqual([]);
        },
    );

    test("orphan branch keeps the selected branch as the base", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "one\ntwo\n");
        await runGit(repo, "checkout", "--orphan", "fresh");
        await writeRepoFile(repo, "a.txt", "one\nchanged\n");
        await writeRepoFile(repo, "b.txt", "new\n");

        const working = await getDiffPayload(repo);
        expect(working!.branch).toBe("fresh");
        expect(fileByPath(working!.files, "a.txt").status).toBe("added");

        const branch = await getDiffPayload(repo, { target: "branch", targetRef: "main" });
        expect(branch!.targetRef).toBe("main");
        expect(fileByPath(branch!.files, "a.txt")).toMatchObject({
            status: "modified",
            oldContents: "one\ntwo\n",
            newContents: "one\nchanged\n",
        });
        expect(fileByPath(branch!.files, "b.txt").status).toBe("untracked");
        const single = await getDiffFile(repo, "a.txt", {
            target: "branch",
            targetRef: "main",
        });
        expect(single).toMatchObject({ status: "modified", oldContents: "one\ntwo\n" });

        const committedOnly = await getDiffPayload(repo, {
            target: "branch",
            targetRef: "main",
            includeWorkingTree: false,
        });
        expect(committedOnly!.files).toEqual([]);
    });

    test("clean repo produces an empty payload with repo metadata", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "hello\n");
        const payload = await getDiffPayload(repo);
        if (!payload) throw new Error("payload was null");
        expect(payload.files).toEqual([]);
        expect(payload.branch).toBe("main");
        expect(payload.head).toMatch(/^[0-9a-f]{7,}$/);
        expect(payload.target).toBe("working-tree");
        expect(payload.targetRef).toBeUndefined();
        expect(payload.mergeBase).toBeUndefined();
        expect(payload.includeWorkingTree).toBeUndefined();
        expect(payload.branches).toEqual([{ name: "main", current: true }]);
    });

    test("returns null for a non-repo directory", async () => {
        const dir = await makeTmpDir();
        dirs.push(dir);
        expect(await getDiffPayload(dir)).toBeNull();
    });

    test("modified file", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "one\ntwo\nthree\n");
        await writeRepoFile(repo, "a.txt", "one\n2\nthree\nfour\n");
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "a.txt");
        expect(file.status).toBe("modified");
        expect(file.additions).toBe(2);
        expect(file.deletions).toBe(1);
        expect(file.rawPatch.startsWith("diff --git")).toBe(true);
        expect(file.oldContents).toBe("one\ntwo\nthree\n");
        expect(file.newContents).toBe("one\n2\nthree\nfour\n");
    });

    test("can limit tracked and untracked work to selected files", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "a\n");
        await commitFile(repo, "b.txt", "b\n");
        await writeRepoFile(repo, "a.txt", "changed a\n");
        await writeRepoFile(repo, "b.txt", "changed b\n");
        await writeRepoFile(repo, "note.txt", "note\n");

        expect((await getDiffPayloadForFiles(repo, ["a.txt"]))!.files.map((f) => f.path)).toEqual([
            "a.txt",
        ]);
        expect(
            (await getDiffPayloadForFiles(repo, ["note.txt"]))!.files.map((f) => f.path),
        ).toEqual(["note.txt"]);
        expect((await getDiffPayloadForFiles(repo, []))!.files).toEqual([]);
    });

    test("handles untracked filenames beginning with a dash", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "before\n");
        await writeRepoFile(repo, "a.txt", "after\n");
        await writeRepoFile(repo, "-test.txt", "new file\n");

        const payload = await getDiffPayload(repo);
        expect(payload!.files.map((file) => file.path).sort()).toEqual(["-test.txt", "a.txt"]);
        for (const file of [
            fileByPath(payload!.files, "-test.txt"),
            await getDiffFile(repo, "-test.txt"),
            fileByPath((await getDiffPayloadForFiles(repo, ["-test.txt"]))!.files, "-test.txt"),
        ]) {
            expect(file).toEqual(
                expect.objectContaining({
                    path: "-test.txt",
                    status: "untracked",
                    additions: 1,
                    oldContents: "",
                    newContents: "new file\n",
                }),
            );
            expect(file!.rawPatch).toContain("+new file");
        }
    });

    test("separates HEAD revisions from tracked paths in full and filtered diffs", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "HEAD", "before\n");
        await commitFile(repo, "old[1].txt", "line1\nline2\nline3\nline4\n");
        await runGit(repo, "checkout", "-b", "feature");
        await runGit(repo, "mv", "old[1].txt", "new[1].txt");
        await writeRepoFile(repo, "new[1].txt", "line1\nchanged\nline3\nline4\n");
        await writeRepoFile(repo, "HEAD", "committed\n");
        await runGit(repo, "add", "--", "HEAD", "new[1].txt");
        await runGit(repo, "commit", "-m", "change files");
        await writeRepoFile(repo, "HEAD", "working tree\n");
        await writeRepoFile(repo, "new1.txt", "unrelated\n");

        const working = await getDiffPayload(repo);
        expect(fileByPath(working!.files, "HEAD").newContents).toBe("working tree\n");
        expect((await getDiffFile(repo, "HEAD"))!.oldContents).toBe("committed\n");
        for (const includeWorkingTree of [false, true]) {
            const options = {
                target: "branch" as const,
                targetRef: "main",
                includeWorkingTree,
            };
            const payload = await getDiffPayload(repo, options);
            const head = fileByPath(payload!.files, "HEAD");
            expect(head.oldContents).toBe("before\n");
            expect(head.newContents).toBe(includeWorkingTree ? "working tree\n" : "committed\n");
            const filtered = (await getDiffPayloadForFiles(repo, ["new[1].txt"], options))!;
            expect(filtered.files).toHaveLength(1);
            for (const file of [
                await getDiffFile(repo, "new[1].txt", options),
                filtered.files[0],
            ]) {
                expect(file).toEqual(
                    expect.objectContaining({
                        path: "new[1].txt",
                        oldPath: "old[1].txt",
                        status: "renamed",
                        oldContents: "line1\nline2\nline3\nline4\n",
                        newContents: "line1\nchanged\nline3\nline4\n",
                    }),
                );
                expect(file!.rawPatch).toContain("-line2");
                expect(file!.rawPatch).toContain("+changed");
            }
        }
    });

    test("staged new file is added", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "hello\n");
        await writeRepoFile(repo, "b.txt", "new file\n");
        await runGit(repo, "add", "b.txt");
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "b.txt");
        expect(file.status).toBe("added");
        expect(file.oldContents).toBe("");
        expect(file.newContents).toBe("new file\n");
    });

    test("deleted file", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "gone\n");
        await rm(path.join(repo, "a.txt"));
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "a.txt");
        expect(file.status).toBe("deleted");
        expect(file.oldContents).toBe("gone\n");
        expect(file.newContents).toBe("");
    });

    test("renamed file with an edit keeps old and new paths", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "old.txt", "line1\nline2\nline3\nline4\n");
        await runGit(repo, "mv", "old.txt", "new.txt");
        await writeRepoFile(repo, "new.txt", "line1\nline2\nline3\nline4\nline5\n");
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "new.txt");
        expect(file.status).toBe("renamed");
        expect(file.oldPath).toBe("old.txt");
        expect(file.skipped).toBeUndefined();
        expect(file.rawPatch).toContain("+line5");
    });

    test("pure rename has no hunks and is skipped", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "old.txt", "same\n");
        await runGit(repo, "mv", "old.txt", "new.txt");
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "new.txt");
        expect(file.status).toBe("renamed");
        expect(file.oldPath).toBe("old.txt");
        expect(file.skipped).toEqual({ reason: "no-hunks" });
        expect(file.rawPatch).toBe("");
    });

    test.each(["diff.mnemonicPrefix", "diff.noprefix"])(
        "untracked files keep their path and contents with %s set",
        async (setting) => {
            const repo = await trackedRepo();
            await commitFile(repo, "a.txt", "hello\n");
            await runGit(repo, "config", setting, "true");
            await writeRepoFile(repo, "notes.txt", "remember\n");
            await writeRepoFile(repo, "b/notes.txt", "nested\n");

            const payload = await getDiffPayload(repo);
            expect(payload!.files).toHaveLength(2);
            for (const [name, contents] of [
                ["notes.txt", "remember\n"],
                ["b/notes.txt", "nested\n"],
            ]) {
                const expected = { path: name, status: "untracked", newContents: contents };
                expect(fileByPath(payload!.files, name)).toMatchObject(expected);
                expect(await getDiffFile(repo, name)).toMatchObject(expected);
            }
        },
    );

    test.each(["absent", "target.txt", "large.txt", "directory", "two\nlines", "trailing\n"])(
        "untracked symlink to %s uses the link target as contents and size",
        async (target) => {
            const repo = await trackedRepo();
            await commitFile(repo, "target.txt", "file contents\n");
            await commitFile(repo, "large.txt", "x".repeat(513 * 1024));
            await commitFile(repo, "directory/child.txt", "directory contents\n");
            await symlink(target, path.join(repo, "link"));

            expect(await runGit(repo, "ls-files", "--others", "--exclude-standard")).toBe("link");
            const payload = await getDiffPayload(repo);
            expect(payload!.files).toHaveLength(1);
            const file = fileByPath(payload!.files, "link");
            expect(file.status).toBe("untracked");
            expect(file.skipped).toBeUndefined();
            expect(file.additions).toBe(target.trimEnd().split("\n").length);
            expect(file.deletions).toBe(0);
            expect(file.rawPatch).toContain("new file mode 120000");
            expect(file.rawPatch).toContain(`+${target.trimEnd().split("\n").join("\n+")}\n`);
            expect(file.rawPatch.includes("\\ No newline at end of file")).toBe(
                !target.endsWith("\n"),
            );
            expect(file.oldContents).toBe("");
            expect(file.newContents).toBe(target);
        },
    );

    test.each(["tab\tlink", "line\nlink", 'quote"link', "back\\slash", "café link"])(
        "untracked symlink named %j keeps its path",
        async (name) => {
            const repo = await trackedRepo();
            await commitFile(repo, "target.txt", "file contents\n");
            await symlink("target.txt", path.join(repo, name));

            const payload = await getDiffPayload(repo);
            expect(payload!.files.map((file) => file.path)).toEqual([name]);
            for (const file of [payload!.files[0], await getDiffFile(repo, name)]) {
                expect(file).toMatchObject({
                    path: name,
                    status: "untracked",
                    additions: 1,
                    oldContents: "",
                    newContents: "target.txt",
                });
                expect(file!.rawPatch).toContain("new file mode 120000");
            }
        },
    );

    test("empty untracked file is included as no-hunks", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "hello\n");
        await writeRepoFile(repo, "empty.txt", "");
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "empty.txt");
        expect(file.status).toBe("untracked");
        expect(file.skipped).toEqual({ reason: "no-hunks" });
        expect(file.rawPatch).toBe("");
    });

    test("untracked binary file is skipped as binary", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "hello\n");
        await writeRepoFile(repo, "blob.bin", Uint8Array.from([0, 1, 2, 255, 0, 7]));
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "blob.bin");
        expect(file.status).toBe("untracked");
        expect(file.skipped).toEqual({ reason: "binary" });
        expect(file.rawPatch).toBe("");
    });

    test("oversized untracked file is skipped as too-large", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "hello\n");
        await writeRepoFile(repo, "big.txt", "x".repeat(513 * 1024));
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "big.txt");
        expect(file.status).toBe("untracked");
        expect(file.additions).toBe(0);
        expect(file.skipped).toEqual({ reason: "too-large" });
        expect(file.rawPatch).toBe("");
    });

    test("oversized tracked file is skipped as too-large", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "big.txt", "small\n");
        await writeRepoFile(repo, "big.txt", `${"y".repeat(513 * 1024)}\n`);
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "big.txt");
        expect(file.status).toBe("modified");
        expect(file.skipped).toEqual({ reason: "too-large" });
        expect(file.rawPatch).toBe("");
        expect(file.oldContents).toBeUndefined();
        expect(file.newContents).toBeUndefined();
    });

    test("CRLF line endings never leak into contents", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "alpha\nbeta\n");
        await writeRepoFile(repo, "a.txt", "alpha\r\nbeta\r\ngamma\r\n");
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "a.txt");
        expect(file.newContents).toBe("alpha\nbeta\ngamma\n");
        expect(file.rawPatch).not.toContain("\r");
    });

    test("re-pointed symlink reports the link target as contents", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "target-a.txt", "a\n");
        await commitFile(repo, "target-b.txt", "b\n");
        await symlink("target-a.txt", path.join(repo, "link"));
        await runGit(repo, "add", "link");
        await runGit(repo, "commit", "-m", "add link");
        await rm(path.join(repo, "link"));
        await symlink("target-b.txt", path.join(repo, "link"));
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "link");
        expect(file.status).toBe("modified");
        expect(file.oldContents).toBe("target-a.txt");
        expect(file.newContents).toBe("target-b.txt");
    });
});

describe("getDiffPayload — branch mode", () => {
    let repo: string;
    let shaA: string;

    beforeAll(async () => {
        repo = await trackedRepo();
        await commitFile(repo, "base.txt", "base\n", "A");
        shaA = await runGit(repo, "rev-parse", "HEAD");
        await commitFile(repo, "main-only.txt", "main\n", "B");
        await runGit(repo, "checkout", "-q", "-b", "feature", shaA);
        await commitFile(repo, "feature.txt", "feat\n", "C");
        await writeRepoFile(repo, "base.txt", "base\nedited\n");
        await writeRepoFile(repo, "note.txt", "note\n");
    });

    test("diffs against the merge base and includes working tree by default", async () => {
        const payload = await getDiffPayload(repo, {
            target: "branch",
            targetRef: "main",
        });
        if (!payload) throw new Error("payload was null");
        expect(payload.target).toBe("branch");
        expect(payload.targetRef).toBe("main");
        expect(payload.mergeBase).toBe(shaA);
        expect(payload.includeWorkingTree).toBe(true);
        const paths = payload.files.map((f) => f.path).sort();
        expect(paths).toEqual(["base.txt", "feature.txt", "note.txt"]);
        expect(fileByPath(payload.files, "note.txt").status).toBe("untracked");
    });

    test("includeWorkingTree: false only diffs committed changes", async () => {
        const payload = await getDiffPayload(repo, {
            target: "branch",
            targetRef: "main",
            includeWorkingTree: false,
        });
        if (!payload) throw new Error("payload was null");
        expect(payload.includeWorkingTree).toBe(false);
        expect(payload.files.map((f) => f.path)).toEqual(["feature.txt"]);
    });

    test("invalid targetRef falls back to the current branch", async () => {
        const payload = await getDiffPayload(repo, {
            target: "branch",
            targetRef: "does-not-exist",
        });
        expect(payload!.targetRef).toBe("feature");
    });

    test("detached HEAD reports branch as HEAD with no current branch", async () => {
        const detached = await trackedRepo();
        await commitFile(detached, "a.txt", "hello\n");
        await runGit(detached, "checkout", "-q", "--detach");
        const payload = await getDiffPayload(detached);
        expect(payload!.branch).toBe("HEAD");
        expect(payload!.branches.every((b) => !b.current)).toBe(true);
    });

    test("a branch called HEAD leaves the current branch unnamed and falls back to HEAD", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "hello\n");
        await runGit(repo, "update-ref", "refs/heads/HEAD", "HEAD");
        const payload = await getDiffPayload(repo, { target: "branch", targetRef: "typo" });
        expect(payload!.targetRef).toBe("HEAD");
        expect(payload!.branches.map((b) => b.name)).not.toContain("");
    });

    test("unrelated histories produce a payload without a merge base", async () => {
        const orphaned = await trackedRepo();
        await commitFile(orphaned, "a.txt", "a\n");
        await runGit(orphaned, "checkout", "-q", "--orphan", "orphan");
        await runGit(orphaned, "commit", "-m", "orphan root");
        const payload = await getDiffPayload(orphaned, {
            target: "branch",
            targetRef: "main",
        });
        if (!payload) throw new Error("payload was null");
        expect(payload.targetRef).toBe("main");
        expect(payload.mergeBase).toBeUndefined();
    });
});

describe("branches list", () => {
    test("lists all branches sorted with exactly one current", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "hello\n");
        await runGit(repo, "branch", "zeta");
        await runGit(repo, "branch", "alpha");
        const payload = await getDiffPayload(repo);
        expect(payload!.branches).toEqual([
            { name: "alpha" },
            { name: "main", current: true },
            { name: "zeta" },
        ]);
    });
});

describe("a tracked path that changes type", () => {
    const branch = { target: "branch" as const, targetRef: "main", includeWorkingTree: false };

    async function swap(repo: string, to: "symlink" | "file"): Promise<void> {
        await rm(path.join(repo, "entry"));
        if (to === "symlink") await symlink("new-target", path.join(repo, "entry"));
        else await writeRepoFile(repo, "entry", "one\ntwo\n");
    }

    for (const to of ["symlink", "file"] as const) {
        const contents = { symlink: "new-target", file: "one\ntwo\n" };
        const from = to === "symlink" ? "file" : "symlink";
        const modes = { symlink: "120000", file: "100644" };

        test.each(["unstaged", "staged", "committed"])(
            `${from} replaced by a ${to} is one modified entry when %s`,
            async (state) => {
                const repo = await trackedRepo();
                if (from === "file") await writeRepoFile(repo, "entry", contents.file);
                else await symlink(contents.symlink, path.join(repo, "entry"));
                await runGit(repo, "add", "entry");
                await commitFile(repo, "z.txt", "z\n");
                await runGit(repo, "checkout", "-b", "feature");
                await swap(repo, to);
                await writeRepoFile(repo, "z.txt", "changed\n");
                if (state !== "unstaged") await runGit(repo, "add", "entry", "z.txt");
                if (state === "committed") await runGit(repo, "commit", "-m", "swap");
                const options = state === "committed" ? branch : {};

                const { files } = (await getDiffPayload(repo, options))!;
                expect(files.map((file) => file.path)).toEqual(["entry", "z.txt"]);
                const entry = files[0];
                expect(entry).toMatchObject({
                    status: "modified",
                    additions: to === "file" ? 2 : 1,
                    deletions: from === "file" ? 2 : 1,
                    oldContents: contents[from],
                    newContents: contents[to],
                });
                expect(entry.oldPath).toBeUndefined();
                expect(entry.rawPatch).toContain(
                    `old mode ${modes[from]}\nnew mode ${modes[to]}\n--- a/entry\n+++ b/entry\n`,
                );
                expect(await getDiffFile(repo, "entry", options)).toEqual(entry);
                expect((await getDiffPayloadForFiles(repo, ["entry"], options))!.files).toEqual([
                    entry,
                ]);

                for (const [side, lineText, lineType] of [
                    ["deletions", contents[from].split("\n")[0], "change-deletion"],
                    ["additions", contents[to].split("\n")[0], "change-addition"],
                ] as const) {
                    const comment = createValidatedComment(entry, {
                        filePath: "entry",
                        side,
                        lineNumber: 1,
                        body: "review",
                        author: { kind: "agent" },
                    });
                    expect(comment).toMatchObject({ lineText, lineType });
                }
            },
        );
    }

    test.each([
        ["an empty", ""],
        ["a binary", "\0\x01"],
        ["an oversized", "x\n".repeat(300 * 1024)],
    ])("the link target still shows when it replaces %s file", async (_name, contents) => {
        const repo = await trackedRepo();
        await commitFile(repo, "entry", contents);
        await swap(repo, "symlink");
        const { files } = (await getDiffPayload(repo))!;
        expect(files).toHaveLength(1);
        expect(files[0]).toMatchObject({
            path: "entry",
            status: "modified",
            additions: 1,
            oldContents: "",
            newContents: "new-target",
        });
        expect(files[0].skipped).toBeUndefined();
        expect(files[0].rawPatch).toContain("+new-target\n");
    });

    test("a symlink replaced by an empty or binary file is listed once", async () => {
        const repo = await trackedRepo();
        await symlink("old-target", path.join(repo, "entry"));
        await runGit(repo, "add", "entry");
        await runGit(repo, "commit", "-m", "link");
        await rm(path.join(repo, "entry"));
        await writeRepoFile(repo, "entry", "");
        const empty = (await getDiffPayload(repo))!.files;
        expect(empty).toHaveLength(1);
        expect(empty[0]).toMatchObject({ oldContents: "old-target", newContents: "" });
        expect(empty[0].skipped).toBeUndefined();

        await writeRepoFile(repo, "entry", "\0\x01");
        const binary = (await getDiffPayload(repo))!.files;
        expect(binary).toHaveLength(1);
        expect(binary[0]).toMatchObject({ status: "modified", skipped: { reason: "binary" } });
    });
});

describe("paths taken from a patch", () => {
    async function outsideFile(): Promise<string> {
        const outside = await makeTmpDir();
        dirs.push(outside);
        await writeRepoFile(outside, "outside.txt", "outside contents\n");
        return outside;
    }

    test.each([
        ["a carriage return", "\r"],
        ["a line separator", "\u2028"],
    ])("file text after %s is never read as a diff header", async (_name, separator) => {
        const outside = await outsideFile();
        const repo = await trackedRepo();
        const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
        await commitFile(repo, "a.txt", `${lines.join("\n")}\n`);
        const relative = path.relative(repo, path.join(outside, "outside.txt"));
        lines[2] = [
            "text",
            "Binary files a and b differ",
            `diff --git a/${relative} b/${relative}`,
        ].join(separator);
        lines[25] = "changed";
        await writeRepoFile(repo, "a.txt", `${lines.join("\n")}\n`);

        const { files } = (await getDiffPayload(repo))!;
        expect(files.map((file) => file.path)).toEqual(["a.txt"]);
        expect(files[0]).toMatchObject({ status: "modified", additions: 2, deletions: 2 });
        expect(files[0].skipped).toBeUndefined();
        expect(files[0].newContents).toBe(`${lines.join("\n")}\n`);
        expect(files[0].rawPatch).toContain(`\n+${lines[2]}\n`);
        expect(files[0].rawPatch).toContain("\n+changed\n");
    });

    test("a submodule path is quoted when diff.submodule is log", async () => {
        const repo = await trackedRepo();
        await commitFile(repo, "a.txt", "hello\n");
        await runGit(repo, "config", "diff.submodule", "log");
        const name = "sub\ndiff --git a/other b/other";
        const commit = await runGit(repo, "rev-parse", "HEAD");
        await runGit(repo, "update-index", "--add", "--cacheinfo", `160000,${commit},${name}`);
        await mkdir(path.join(repo, name), { recursive: true });

        const { files } = (await getDiffPayload(repo))!;
        expect(files.map((file) => file.path)).toEqual([name]);
    });

    test("a file name containing another path is not mistaken for that path", async () => {
        const repo = await trackedRepo();
        await writeRepoFile(repo, ".gitignore", ".env\n");
        await writeRepoFile(repo, ".env", "ignored contents\n");
        await writeRepoFile(repo, "a.js", "one\n");
        const names = [".env b/1", ".env b/2", "a.js b/logo.bin"];
        await writeRepoFile(repo, names[0], "");
        await writeRepoFile(repo, names[1], "");
        await writeRepoFile(repo, names[2], new Uint8Array([0, 1]));
        await runGit(repo, "add", ".");
        await runGit(repo, "commit", "-m", "init");
        for (const name of names) await rm(path.join(repo, name));
        await writeRepoFile(repo, "a.js", "one\ntwo\n");

        const { files } = (await getDiffPayload(repo))!;
        expect(files.map((file) => file.path).sort()).toEqual([
            ".env b/1",
            ".env b/2",
            "a.js",
            "a.js b/logo.bin",
        ]);
        expect(fileByPath(files, "a.js").rawPatch).toContain("+two\n");
        expect(await getDiffFile(repo, "a.js b/logo.bin")).toMatchObject({ status: "deleted" });
    });

    test("working tree reads stay inside the repo", async () => {
        const outside = await outsideFile();
        const repo = await trackedRepo();
        await writeRepoFile(repo, "dir/..inside.txt", "inside\n");
        await symlink(outside, path.join(repo, "link"));

        const relative = path.relative(repo, path.join(outside, "outside.txt"));
        expect(await readWorkingTreeFile(repo, relative)).toBeNull();
        expect(await readWorkingTreeFile(repo, "link/outside.txt")).toBeNull();
        expect(await readWorkingTreeFile(repo, "link")).toBe(outside);
        expect(await readWorkingTreeFile(repo, "dir/..inside.txt")).toBe("inside\n");
    });
});

describe("Git output decoding", () => {
    test("preserves large UTF-8 contents and patches from Git", async () => {
        const repo = await trackedRepo();
        // Just under the 512 KB limit, so Git's output always arrives in enough chunks
        // for one of them to end partway through a character.
        const original = `${"€".repeat(170_000)}\n`;
        const modified = `${original}end\n`;
        await commitFile(repo, "a.txt", original);
        await writeRepoFile(repo, "a.txt", modified);
        const payload = await getDiffPayload(repo);
        const file = fileByPath(payload!.files, "a.txt");
        expect(file.oldContents === original).toBe(true);
        expect(file.oldContents?.length).toBe(170_001);
        expect(file.newContents === modified).toBe(true);
        expect(file.rawPatch.includes(original)).toBe(true);
        expect(file.rawPatch).not.toContain("\uFFFD");
    });
});
