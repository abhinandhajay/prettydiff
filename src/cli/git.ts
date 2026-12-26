import { spawn } from "node:child_process";
import { lstat, readFile, readlink, realpath } from "node:fs/promises";
import path from "node:path";

import parseDiffLib from "parse-diff";

import type { BranchRef, DiffOptions, DiffPayload, ParsedFile, FileStatus } from "./types.js";

const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";
const MAX_UNTRACKED_BYTES = 512 * 1024;
const MAX_CONTENT_BYTES = 512 * 1024;

interface RunResult {
    stdout: string;
    stderr: string;
    code: number;
}

function run(
    cmd: string,
    args: string[],
    cwd: string,
    allowedExitCodes: number[] = [0],
): Promise<RunResult> {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => (stdout += chunk));
        child.stderr.on("data", (chunk: string) => (stderr += chunk));
        child.on("error", reject);
        child.on("close", (code: number | null) => {
            const c = code ?? 0;
            if (allowedExitCodes.includes(c)) {
                resolve({ stdout, stderr, code: c });
            } else {
                reject(
                    new Error(
                        `${cmd} ${args.join(" ")} exited ${c}: ${stderr.trim() || stdout.trim()}`,
                    ),
                );
            }
        });
    });
}

export async function getRepoRoot(cwd: string): Promise<string | null> {
    try {
        const r = await run("git", ["rev-parse", "--show-toplevel"], cwd);
        return r.stdout.trim() || null;
    } catch {
        return null;
    }
}

// Realpathed so symlinked and real spellings of the same worktree hash to one repo id.
export async function canonicalRepoRoot(cwd: string): Promise<string | null> {
    const root = await getRepoRoot(cwd);
    if (!root) return null;
    try {
        return await realpath(root);
    } catch {
        return root;
    }
}

export async function getBranch(cwd: string): Promise<string> {
    try {
        const r = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], cwd);
        return r.stdout.trim();
    } catch {
        // Before the first commit HEAD only resolves as a symbolic ref.
        try {
            const r = await run("git", ["symbolic-ref", "--short", "-q", "HEAD"], cwd);
            return r.stdout.trim() || "(detached)";
        } catch {
            return "(detached)";
        }
    }
}

async function getBranches(cwd: string, currentBranch: string): Promise<BranchRef[]> {
    try {
        const r = await run(
            "git",
            ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"],
            cwd,
        );
        const seen = new Set<string>();
        const branches: BranchRef[] = [];
        for (const line of r.stdout.split("\n")) {
            const name = line.trim();
            if (!name || name.endsWith("/HEAD") || seen.has(name)) continue;
            seen.add(name);
            branches.push({
                name,
                ...(name === currentBranch ? { current: true } : {}),
            });
        }
        if (currentBranch && currentBranch !== "HEAD" && currentBranch !== "(detached)") {
            if (!seen.has(currentBranch)) {
                branches.unshift({ name: currentBranch, current: true });
            }
        }
        return branches.sort((a, b) => a.name.localeCompare(b.name));
    } catch {
        return currentBranch && currentBranch !== "(detached)"
            ? [{ name: currentBranch, current: true }]
            : [{ name: "HEAD", current: true }];
    }
}

async function getHead(cwd: string): Promise<string> {
    try {
        const r = await run("git", ["rev-parse", "--short", "HEAD"], cwd);
        return r.stdout.trim();
    } catch {
        return "";
    }
}

async function getTrackedDiff(
    cwd: string,
    baseRef: string,
    newRef: string | null,
    filePaths?: string[],
): Promise<string> {
    const r = await run(
        "git",
        [
            ...(filePaths ? ["--literal-pathspecs"] : []),
            "diff",
            baseRef,
            ...(newRef ? [newRef] : []),
            "--no-color",
            "--no-ext-diff",
            "--ignore-cr-at-eol",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--",
            ...(filePaths ?? []),
        ],
        cwd,
    );
    return normalizeLineEndings(r.stdout);
}

async function includeRenamePairs(
    cwd: string,
    baseRef: string,
    newRef: string | null,
    filePaths: string[],
): Promise<string[]> {
    const requestedPaths = new Set(filePaths);
    const r = await run(
        "git",
        [
            "diff",
            baseRef,
            ...(newRef ? [newRef] : []),
            "--name-status",
            "-z",
            "--find-renames",
            "--",
        ],
        cwd,
    );
    const fields = r.stdout.split("\0");
    for (let index = 0; index < fields.length;) {
        const status = fields[index++];
        if (!status) continue;
        const oldPath = fields[index++];
        if (!oldPath) continue;
        if (!status.startsWith("R") && !status.startsWith("C")) continue;
        const newPath = fields[index++];
        if (!newPath) continue;
        if (requestedPaths.has(oldPath) || requestedPaths.has(newPath)) {
            requestedPaths.add(oldPath);
            requestedPaths.add(newPath);
        }
    }
    return [...requestedPaths];
}

async function getFileAtRef(cwd: string, ref: string, relPath: string): Promise<string | null> {
    try {
        // exit 128 means the path doesn't exist at the ref (e.g. an added file).
        const r = await run("git", ["show", `${ref}:${relPath}`], cwd, [0, 128]);
        return r.code === 0 ? r.stdout : null;
    } catch {
        return null;
    }
}

async function readWorkingTreeFile(cwd: string, relPath: string): Promise<string | null> {
    try {
        const filePath = path.join(cwd, relPath);
        const fileStat = await lstat(filePath);
        return fileStat.isSymbolicLink()
            ? await readlink(filePath, "utf8")
            : await readFile(filePath, "utf8");
    } catch {
        return null;
    }
}

function normalizeLineEndings(contents: string): string {
    return contents.replace(/\r\n/g, "\n");
}

interface FileSides {
    oldContents: string;
    newContents: string;
    sizeBytes: number;
}

async function loadFileSides(
    cwd: string,
    file: ParsedFile,
    baseRef: string,
    newRef: string | null,
): Promise<FileSides | "too-large"> {
    const oldRef = file.oldPath ?? file.path;
    const needsOld = file.status !== "added" && file.status !== "untracked";
    const needsNew = file.status !== "deleted";

    const [oldRaw, newRaw] = await Promise.all([
        needsOld ? getFileAtRef(cwd, baseRef, oldRef) : Promise.resolve(""),
        needsNew
            ? newRef
                ? getFileAtRef(cwd, newRef, file.path)
                : readWorkingTreeFile(cwd, file.path)
            : Promise.resolve(""),
    ]);

    const oldContents = oldRaw ?? "";
    const newContents = newRaw ?? "";
    const sizeBytes = Math.max(
        Buffer.byteLength(oldContents, "utf8"),
        Buffer.byteLength(newContents, "utf8"),
    );
    if (sizeBytes > MAX_CONTENT_BYTES) return "too-large";
    return {
        oldContents: normalizeLineEndings(oldContents),
        newContents: normalizeLineEndings(newContents),
        sizeBytes,
    };
}

async function getUntrackedFiles(cwd: string, filePaths?: string[]): Promise<string[]> {
    const r = await run(
        "git",
        [
            ...(filePaths ? ["--literal-pathspecs"] : []),
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            ...(filePaths ? ["--", ...filePaths] : []),
        ],
        cwd,
    );
    if (!r.stdout) return [];
    return r.stdout.split("\0").filter(Boolean);
}

async function synthesizeUntrackedPatch(
    cwd: string,
    relPath: string,
): Promise<{ patch: string; tooLarge?: boolean }> {
    const abs = path.join(cwd, relPath);
    let size = 0;
    try {
        const s = await lstat(abs);
        if (s.isSymbolicLink()) {
            // git diff --no-index can treat a directory symlink as a directory.
            const target = await readlink(abs, "utf8");
            const lines = target.split("\n");
            if (target.endsWith("\n")) lines.pop();
            return {
                patch: normalizeLineEndings(
                    [
                        `diff --git ${quoteGitPath(`a/${relPath}`)} ${quoteGitPath(`b/${relPath}`)}`,
                        "new file mode 120000",
                        "--- /dev/null",
                        `+++ ${quoteGitPath(`b/${relPath}`)}`,
                        `@@ -0,0 +1,${lines.length} @@`,
                        ...lines.map((line) => `+${line}`),
                        ...(target.endsWith("\n") ? [] : ["\\ No newline at end of file"]),
                        "",
                    ].join("\n"),
                ),
            };
        }
        size = s.size;
    } catch {
        return { patch: "" };
    }

    if (size > MAX_UNTRACKED_BYTES) {
        // Placeholder hunk keeps the file visible in the payload; the caller
        // marks it too-large and clears the patch before serving.
        const kb = Math.round(size / 1024);
        const patch = [
            `diff --git ${quoteGitPath(`a/${relPath}`)} ${quoteGitPath(`b/${relPath}`)}`,
            `new file mode 100644`,
            `--- /dev/null`,
            `+++ ${quoteGitPath(`b/${relPath}`)}`,
            `@@ -0,0 +1,1 @@`,
            `+[prettydiff: file skipped — ${kb} KB exceeds 512 KB limit]`,
            "",
        ].join("\n");
        return { patch, tooLarge: true };
    }

    const r = await run(
        "git",
        [
            "diff",
            "--no-index",
            "--no-color",
            "--no-ext-diff",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--",
            NULL_DEVICE,
            relPath,
        ],
        cwd,
        [0, 1],
    );
    if (!r.stdout) return { patch: "" };

    return { patch: normalizeLineEndings(r.stdout) };
}

function splitCombinedPatch(combined: string): string[] {
    if (!combined.trim()) return [];
    const parts = combined.split(/(?=^diff --git )/m);
    return parts.filter((p) => p.trim().length > 0);
}

function quoteGitPath(value: string): string {
    const quoted = [...value]
        .map((char) => {
            const code = char.charCodeAt(0);
            return code < 32 || code === 127 || char === '"' || char === "\\"
                ? `\\${code.toString(8).padStart(3, "0")}`
                : char;
        })
        .join("");
    return `"${quoted}"`;
}

function decodeGitPath(value: string): string {
    if (!value.startsWith('"') || !value.endsWith('"')) return value;
    const escapes: Record<string, string> = {
        a: "\x07",
        b: "\b",
        t: "\t",
        n: "\n",
        v: "\v",
        f: "\f",
        r: "\r",
        '"': '"',
        "\\": "\\",
    };
    // Octal escapes encode bytes, including multi-byte UTF-8 characters.
    const bytes: Buffer[] = [];
    const contents = value.slice(1, -1);
    let start = 0;
    for (const match of contents.matchAll(/\\([0-7]{3}|[abtnvfr"\\])/g)) {
        bytes.push(Buffer.from(contents.slice(start, match.index)));
        bytes.push(
            /^[0-7]/.test(match[1])
                ? Buffer.from([parseInt(match[1], 8)])
                : Buffer.from(escapes[match[1]]),
        );
        start = match.index + match[0].length;
    }
    bytes.push(Buffer.from(contents.slice(start)));
    return Buffer.concat(bytes).toString("utf8");
}

function parseGitPatch(block: string): parseDiffLib.File[] {
    const parsed = parseDiffLib(block);
    // parse-diff strips quotes and whitespace before callers can decode them.
    const lines = block.split("\n");
    const header = /^diff --git ("(?:\\.|[^"\\])*"|a\/.*?) ("(?:\\.|[^"\\])*"|b\/.*)$/.exec(
        lines[0],
    );
    let from = header ? decodeGitPath(header[1]).replace(/^a\//, "") : undefined;
    let to = header ? decodeGitPath(header[2]).replace(/^b\//, "") : undefined;
    for (const line of lines.slice(1)) {
        if (line.startsWith("@@")) break;
        if (line.startsWith("--- "))
            from = decodeGitPath(line.slice(4).replace(/\t.*$/, "")).replace(/^a\//, "");
        if (line.startsWith("+++ "))
            to = decodeGitPath(line.slice(4).replace(/\t.*$/, "")).replace(/^b\//, "");
        if (line.startsWith("rename from ")) from = decodeGitPath(line.slice(12));
        if (line.startsWith("rename to ")) to = decodeGitPath(line.slice(10));
        if (line.startsWith("copy from ")) from = decodeGitPath(line.slice(10));
        if (line.startsWith("copy to ")) to = decodeGitPath(line.slice(8));
    }
    for (const file of parsed) {
        if (from !== undefined) file.from = from;
        if (to !== undefined) file.to = to;
    }
    return parsed;
}

function getPatchPaths(patch: string): Set<string> {
    const paths = new Set<string>();
    for (const block of splitCombinedPatch(patch)) {
        for (const parsed of parseGitPatch(block)) {
            const { path: filePath, oldPath } = normalizePath(parsed);
            paths.add(filePath);
            if (oldPath) paths.add(oldPath);
        }
    }
    return paths;
}

function inferStatus(parsed: parseDiffLib.File, isUntracked: boolean): FileStatus {
    if (isUntracked) return "untracked";
    if (parsed.new) return "added";
    if (parsed.deleted) return "deleted";
    if (
        parsed.from &&
        parsed.to &&
        parsed.from !== parsed.to &&
        parsed.from !== "/dev/null" &&
        parsed.to !== "/dev/null"
    ) {
        return "renamed";
    }
    return "modified";
}

function normalizePath(parsed: parseDiffLib.File): {
    path: string;
    oldPath?: string;
} {
    const to = parsed.to;
    const from = parsed.from;
    if (parsed.deleted && from) return { path: from };
    if (parsed.new && to) return { path: to };
    if (from && to && from !== to) return { path: to, oldPath: from };
    return { path: to ?? from ?? "(unknown)" };
}

async function isCommit(cwd: string, ref: string): Promise<boolean> {
    try {
        await run("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd);
        return true;
    } catch {
        return false;
    }
}

async function resolveTargetRef(
    cwd: string,
    requestedTargetRef: string | undefined,
    currentBranch: string,
): Promise<string> {
    const fallback = currentBranch && currentBranch !== "(detached)" ? currentBranch : "HEAD";
    const targetRef = requestedTargetRef?.trim() || fallback;
    try {
        await run("git", ["rev-parse", "--verify", `${targetRef}^{commit}`], cwd);
        return targetRef;
    } catch {
        return fallback;
    }
}

async function resolveMergeBase(cwd: string, targetRef: string): Promise<string | null> {
    try {
        // exit 1 means no common ancestor (unrelated histories).
        const r = await run("git", ["merge-base", targetRef, "HEAD"], cwd, [0, 1]);
        const sha = r.stdout.trim();
        return r.code === 0 && sha ? sha : null;
    } catch {
        return null;
    }
}

export async function getDiffPayload(
    cwd: string,
    requestedOptions: Partial<DiffOptions> = {},
): Promise<DiffPayload | null> {
    return buildDiffPayload(cwd, requestedOptions);
}

export async function getDiffPayloadForFiles(
    cwd: string,
    filePaths: string[],
    requestedOptions: Partial<DiffOptions> = {},
): Promise<DiffPayload | null> {
    return buildDiffPayload(cwd, requestedOptions, [...new Set(filePaths)]);
}

export async function getDiffFile(
    repoRoot: string,
    filePath: string,
    requestedOptions: Partial<DiffOptions> = {},
): Promise<ParsedFile | undefined> {
    const payload = await buildDiffPayload(repoRoot, requestedOptions, [filePath], true);
    return payload?.files.find((file) => file.path === filePath);
}

async function buildDiffPayload(
    cwd: string,
    requestedOptions: Partial<DiffOptions>,
    filePaths?: string[],
    minimalMetadata = false,
): Promise<DiffPayload | null> {
    const repoRoot = minimalMetadata ? cwd : await getRepoRoot(cwd);
    if (!repoRoot) return null;

    const target = requestedOptions.target ?? "working-tree";
    const [branch, head] = await Promise.all([
        minimalMetadata && target !== "branch" ? Promise.resolve("") : getBranch(repoRoot),
        getHead(repoRoot),
    ]);
    const targetRef =
        target === "branch"
            ? await resolveTargetRef(repoRoot, requestedOptions.targetRef, branch)
            : undefined;
    const mergeBase = targetRef ? await resolveMergeBase(repoRoot, targetRef) : null;
    // An unborn repo has no commits, so diff against the empty tree instead of HEAD.
    const emptyTree = head
        ? null
        : (await run("git", ["hash-object", "-t", "tree", "--stdin"], repoRoot)).stdout.trim();
    const includeWorkingTree = target !== "branch" || (requestedOptions.includeWorkingTree ?? true);
    // An orphan branch can still compare its working tree against a committed
    // target branch, but it has no commits of its own to compare.
    const branchBase =
        mergeBase ??
        (emptyTree && (!includeWorkingTree || !(targetRef && (await isCommit(repoRoot, targetRef))))
            ? emptyTree
            : (targetRef ?? "HEAD"));
    const baseRef = target === "branch" ? branchBase : (emptyTree ?? "HEAD");
    const newRef = includeWorkingTree ? null : (emptyTree ?? "HEAD");
    const hasPathFilter = filePaths !== undefined;
    const hasPaths = (filePaths?.length ?? 0) > 0;
    const trackedFilePaths = hasPaths
        ? await includeRenamePairs(repoRoot, baseRef, newRef, filePaths!)
        : filePaths;

    const [trackedPatch, untrackedList, branches] = await Promise.all([
        hasPathFilter && !hasPaths
            ? Promise.resolve("")
            : getTrackedDiff(repoRoot, baseRef, newRef, trackedFilePaths),
        includeWorkingTree && (!hasPathFilter || hasPaths)
            ? getUntrackedFiles(repoRoot, filePaths)
            : Promise.resolve([]),
        minimalMetadata ? Promise.resolve([]) : getBranches(repoRoot, branch),
    ]);

    const trackedPaths = getPatchPaths(trackedPatch);
    const synthesized = await Promise.all(
        untrackedList
            .filter((rel) => !trackedPaths.has(rel))
            .map(async (rel) => ({
                rel,
                ...(await synthesizeUntrackedPatch(repoRoot, rel)),
            })),
    );
    const untrackedPaths = new Set<string>();
    const oversizedPaths = new Set<string>();
    const untrackedPatches: string[] = [];
    for (const { rel, patch, tooLarge } of synthesized) {
        if (patch) {
            untrackedPaths.add(rel);
            if (tooLarge) oversizedPaths.add(rel);
            untrackedPatches.push(patch);
        }
    }

    const combined = [trackedPatch, ...untrackedPatches].filter((s) => s && s.trim()).join("\n");

    const fileBlocks = splitCombinedPatch(combined);

    const files: ParsedFile[] = [];
    for (const block of fileBlocks) {
        const parsedArr = parseGitPatch(block);
        const isBinary = /^Binary files .* differ$/m.test(block);
        for (const p of parsedArr) {
            const { path: filePath, oldPath } = normalizePath(p);
            const isUntracked = untrackedPaths.has(filePath);
            const status = inferStatus(p, isUntracked);
            const hasHunks = (p.chunks?.length ?? 0) > 0;
            const skipped: ParsedFile["skipped"] = isBinary
                ? { reason: "binary" }
                : oversizedPaths.has(filePath)
                  ? { reason: "too-large" }
                  : !hasHunks
                    ? { reason: "no-hunks" }
                    : undefined;
            files.push({
                path: filePath,
                oldPath,
                status,
                additions: p.additions ?? 0,
                deletions: p.deletions ?? 0,
                rawPatch: skipped ? "" : block,
                ...(isBinary ? { binary: true } : {}),
                ...(skipped ? { skipped } : {}),
            });
        }
    }

    await Promise.all(
        files.map(async (file) => {
            if (file.skipped || file.binary) return;
            const sides = await loadFileSides(repoRoot, file, baseRef, newRef);
            if (sides === "too-large") {
                file.rawPatch = "";
                file.skipped = { reason: "too-large" };
                return;
            }
            file.oldContents = sides.oldContents;
            file.newContents = sides.newContents;
        }),
    );

    return {
        repoRoot,
        branch,
        branches,
        head,
        target,
        ...(targetRef ? { targetRef } : {}),
        ...(mergeBase ? { mergeBase } : {}),
        ...(target === "branch" ? { includeWorkingTree } : {}),
        generatedAt: new Date().toISOString(),
        files,
    };
}
