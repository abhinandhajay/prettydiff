import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { CommentStore } from "./src/cli/commentStore.js";

import type { DiffPayload } from "./src/cli/types.js";

const here = path.dirname(fileURLToPath(import.meta.url));

function refOffset(ref: string): number {
    let total = 0;
    for (const char of ref) total += char.charCodeAt(0);
    return total;
}

const DEV_HUB_ID = "dev-hub";
const DEV_REPOS = [
    { id: "00000000000a", repoRoot: "/Users/dev/example/app", isHub: true, branch: "main" },
    { id: "00000000000b", repoRoot: "/Users/dev/example/api", branch: "feat/replies" },
    { id: "00000000000c", repoRoot: "/Users/dev/example/monorepo", branch: "release/2.4" },
    {
        id: "00000000000d",
        repoRoot:
            "/Users/dev/example/clients/acme-corporation/projects/2026/website-redesign-quarterly-marketing-campaign-landing-pages",
        branch: "feature/extremely-long-branch-name-for-truncation-testing",
    },
];

function applyDevRepo(payload: DiffPayload, url: URL): DiffPayload | null {
    const repoId = url.searchParams.get("repo");
    if (!repoId) return payload;
    const repo = DEV_REPOS.find((r) => r.id === repoId);
    if (!repo) return null;
    return {
        ...payload,
        repoRoot: repo.repoRoot,
        branch: repo.branch,
        // Vary the file list per repo so switching visibly changes content.
        files: repo.isHub
            ? payload.files
            : payload.files.filter((_, index) => (index + refOffset(repo.id)) % 4 !== 0),
    };
}

function applyDevFixtureOptions(payload: DiffPayload, url: URL): DiffPayload {
    const target = url.searchParams.get("target") === "branch" ? "branch" : "working-tree";
    const { branches, files } = payload;
    const fallbackTargetRef = branches.find((branch) => !branch.current)?.name ?? payload.branch;
    const targetRef = url.searchParams.get("targetRef") || payload.targetRef || fallbackTargetRef;
    const branchOptions = branches.some((branch) => branch.name === targetRef)
        ? branches
        : [{ name: targetRef }, ...branches];
    const includeWorkingTree = url.searchParams.get("includeWorkingTree") !== "0";
    const visibleFiles =
        target === "working-tree"
            ? files
            : files.filter((_, index) => (index + refOffset(targetRef)) % 3 !== 0);

    return {
        ...payload,
        branches: branchOptions,
        target,
        ...(target === "branch"
            ? { targetRef, mergeBase: "f1a7b3e0c9d2e4f6", includeWorkingTree }
            : {}),
        files:
            target === "branch" && !includeWorkingTree
                ? visibleFiles.filter((file) => file.status !== "untracked")
                : visibleFiles,
    };
}

function fixtureFor(url: URL): string {
    switch (url.searchParams.get("fixture")) {
        case "empty":
            return "sample-diff-empty.json";
        case "xl":
            return "sample-diff-xl.json";
        default:
            return "sample-diff.json";
    }
}

export default defineConfig({
    root: here,
    plugins: [
        react(),
        tailwindcss(),
        {
            name: "prettydiff-dev-fixture",
            configureServer(server) {
                // Never the default folder, which holds the user's real comments.
                const comments = new CommentStore(
                    path.join(tmpdir(), `prettydiff-dev-${crypto.randomUUID()}`),
                );
                server.middlewares.use(async (req, res, next) => {
                    const sendJson = (body: unknown, status = 200) => {
                        res.statusCode = status;
                        res.setHeader("content-type", "application/json");
                        res.end(JSON.stringify(body));
                    };
                    const readBody = async () => {
                        const chunks: Buffer[] = [];
                        for await (const chunk of req) chunks.push(Buffer.from(chunk));
                        return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
                    };
                    if (req.url && req.url.startsWith("/api/comments")) {
                        const url = new URL(req.url, "http://localhost");
                        const repoId = url.searchParams.get("repo") || DEV_REPOS[0]!.id;
                        const repo = DEV_REPOS.find((r) => r.id === repoId);
                        if (!repo) {
                            sendJson({ error: "unknown repo" }, 404);
                            return;
                        }
                        const { repoRoot } = repo;
                        try {
                            if (req.method === "GET") {
                                const snapshot = await comments.get(repoId, repoRoot);
                                const etag = `"${snapshot.revision}"`;
                                if (req.headers["if-none-match"] === etag) {
                                    res.statusCode = 304;
                                    res.end();
                                } else {
                                    res.setHeader("etag", etag);
                                    sendJson(snapshot);
                                }
                                return;
                            }
                            const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
                            const body = await readBody();
                            const route = `${req.method} ${url.pathname}`;
                            if (route === "POST /api/comments") {
                                const comment = {
                                    ...body,
                                    id: body.id ?? crypto.randomUUID(),
                                    createdAt: Date.now(),
                                    author: { kind: "user" },
                                };
                                const snapshot = await comments.create(repoId, repoRoot, comment);
                                sendJson({ ...snapshot, comment });
                            } else if (route === "POST /api/comments/import") {
                                sendJson(
                                    await comments.import(repoId, repoRoot, body.comments ?? {}),
                                );
                            } else if (req.method === "PATCH") {
                                if (typeof body.body !== "string")
                                    throw new Error("invalid request");
                                sendJson(await comments.update(repoId, repoRoot, id, body.body));
                            } else if (req.method === "DELETE") {
                                sendJson(await comments.delete(repoId, repoRoot, id));
                            } else {
                                throw new Error("comment not found");
                            }
                        } catch (error) {
                            const { message } = error as Error;
                            sendJson(
                                { error: message },
                                message === "comment not found" ? 404 : 400,
                            );
                        }
                        return;
                    }
                    if (req.url && req.url.startsWith("/api/hub/repos")) {
                        sendJson({ hubId: DEV_HUB_ID, repos: DEV_REPOS });
                        return;
                    }
                    if (req.url && req.url.startsWith("/api/hub")) {
                        sendJson({ app: "prettydiff", version: "dev", hubId: DEV_HUB_ID });
                        return;
                    }
                    if (req.url && req.url.startsWith("/api/diff")) {
                        const url = new URL(req.url, "http://localhost");
                        const fixture = fixtureFor(url);
                        try {
                            const text = await readFile(
                                path.join(here, "fixtures", fixture),
                                "utf8",
                            );
                            const scoped = applyDevRepo(JSON.parse(text), url);
                            if (!scoped) {
                                sendJson({ error: "unknown repo" }, 404);
                                return;
                            }
                            sendJson(applyDevFixtureOptions(scoped, url));
                        } catch (err) {
                            res.statusCode = 500;
                            res.end(`fixture error: ${(err as Error).message}`);
                        }
                        return;
                    }
                    next();
                });
            },
        },
    ],
    resolve: {
        alias: {
            "@": path.resolve(here, "src/web"),
        },
    },
    build: {
        outDir: "dist/web",
        emptyOutDir: true,
    },
});
