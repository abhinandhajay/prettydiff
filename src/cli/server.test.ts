import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { symlink } from "node:fs/promises";
import { connect } from "node:net";
import os from "node:os";
import path from "node:path";

import {
    cleanupDir,
    commitFile,
    makeRepo,
    makeTmpDir,
    writeRepoFile,
} from "../../test/helpers/tmpRepo";
import { makeWebRoot, SPA_MARKER } from "../../test/helpers/webRoot";

import { HubRegistry, repoIdFor } from "./registry.js";
import { startServer, type StartedServer } from "./server.js";

import type { DiffPayload, HubIdentity, HubReposResponse, RegisterResponse } from "./types.js";

const dirs: string[] = [];
let repo: string;
let webRoot: string;

beforeAll(async () => {
    repo = await makeRepo();
    dirs.push(repo);
    await commitFile(repo, "a.txt", "one\ntwo\n");
    await writeRepoFile(repo, "a.txt", "one\n2\n");
    webRoot = await makeWebRoot();
    dirs.push(webRoot);
});

afterAll(async () => {
    await Promise.all(dirs.map((d) => cleanupDir(d)));
});

function startTestServer(root: string, web?: string): Promise<StartedServer> {
    const registry = new HubRegistry();
    registry.register(root, "test-client", { isHub: true });
    // Port 0 lets the OS pick a free ephemeral port; the returned url has the real one.
    return startServer({
        port: 0,
        version: "0.0.0-test",
        hubId: "hub-test",
        registry,
        webRoot: web,
    });
}

async function withServer(
    root: string,
    fn: (srv: StartedServer) => Promise<void>,
    web?: string,
): Promise<void> {
    const srv = await startTestServer(root, web);
    try {
        await fn(srv);
    } finally {
        await srv.close();
    }
}

describe("Host validation", () => {
    const routes = [
        "/api/diff",
        "/api/comments",
        "/api/hub/repos",
        "/api/hub",
        "/",
        "/assets/app.js",
    ];

    test("rejects foreign, missing, and malformed Hosts before serving reads", async () => {
        await withServer(
            repo,
            async (srv) => {
                for (const host of [
                    "attacker.example",
                    `attacker.example:${srv.port}`,
                    "",
                    "localhost.attacker.example",
                    "127.0.0.1.attacker.example",
                    "localhost@attacker.example",
                    "localhost:invalid",
                    "localhost:80:90",
                    "[::1].attacker.example",
                    "::1",
                ]) {
                    for (const route of routes) {
                        const res = await fetch(srv.url + route, { headers: { host } });
                        // The HTTP adapter may reject malformed authorities before middleware runs.
                        expect([400, 403]).toContain(res.status);
                        if (res.status === 403) {
                            expect(await res.json()).toEqual({ error: "forbidden" });
                        } else {
                            const body = await res.text();
                            expect(body).not.toContain(repo);
                            expect(body).not.toContain("newContents");
                        }
                    }
                }
                const head = await fetch(`${srv.url}/api/diff`, {
                    method: "HEAD",
                    headers: { host: "attacker.example" },
                });
                expect(head.status).toBe(403);
            },
            webRoot,
        );
    });

    test("allows local Hosts with and without ephemeral ports, without requiring JSON", async () => {
        await withServer(
            repo,
            async (srv) => {
                for (const hostname of ["localhost", "LOCALHOST", "127.0.0.1", "[::1]"]) {
                    for (const host of [hostname, `${hostname}:${srv.port}`]) {
                        for (const route of routes) {
                            const res = await fetch(srv.url + route, { headers: { host } });
                            expect(res.status).toBe(200);
                            await res.text();
                        }
                    }
                }
            },
            webRoot,
        );
    });
});

describe("GET /api/diff", () => {
    test("returns the diff payload", async () => {
        await withServer(repo, async (srv) => {
            const res = await fetch(`${srv.url}/api/diff`);
            expect(res.status).toBe(200);
            const payload = (await res.json()) as DiffPayload;
            expect(payload.target).toBe("working-tree");
            expect(payload.files).toHaveLength(1);
            expect(payload.files[0]!.path).toBe("a.txt");
        });
    });

    test("honors target=branch with targetRef", async () => {
        await withServer(repo, async (srv) => {
            const res = await fetch(`${srv.url}/api/diff?target=branch&targetRef=main`);
            const payload = (await res.json()) as DiffPayload;
            expect(payload.target).toBe("branch");
            expect(payload.targetRef).toBe("main");
            expect(payload.includeWorkingTree).toBe(true);
        });
    });

    test("honors includeWorkingTree=0", async () => {
        await withServer(repo, async (srv) => {
            const res = await fetch(
                `${srv.url}/api/diff?target=branch&targetRef=main&includeWorkingTree=0`,
            );
            const payload = (await res.json()) as DiffPayload;
            expect(payload.includeWorkingTree).toBe(false);
        });
    });

    test("coerces unknown targets to working-tree", async () => {
        await withServer(repo, async (srv) => {
            const res = await fetch(`${srv.url}/api/diff?target=garbage`);
            const payload = (await res.json()) as DiffPayload;
            expect(payload.target).toBe("working-tree");
        });
    });

    test("returns 500 for a non-repo root", async () => {
        const dir = await makeTmpDir();
        dirs.push(dir);
        await withServer(dir, async (srv) => {
            const res = await fetch(`${srv.url}/api/diff`);
            expect(res.status).toBe(500);
            expect(await res.json()).toEqual({ error: "not a git repository" });
        });
    });
});

describe("static serving", () => {
    test("returns 500 when the web bundle is missing", async () => {
        // Default webRoot resolves next to the source file, where no bundle exists.
        await withServer(repo, async (srv) => {
            const res = await fetch(srv.url);
            expect(res.status).toBe(500);
            expect(await res.text()).toBe("prettydiff: web bundle missing. Reinstall the package.");
        });
    });

    test("serves index.html for / and client routes", async () => {
        await withServer(
            repo,
            async (srv) => {
                for (const route of ["/", "/some/client/route"]) {
                    const res = await fetch(srv.url + route);
                    expect(res.status).toBe(200);
                    expect(await res.text()).toContain(SPA_MARKER);
                }
            },
            webRoot,
        );
    });

    test("serves bundle assets", async () => {
        await withServer(
            repo,
            async (srv) => {
                const res = await fetch(`${srv.url}/assets/app.js`);
                expect(res.status).toBe(200);
                expect(res.headers.get("content-type")).toContain("javascript");
            },
            webRoot,
        );
    });
});

describe("close", () => {
    test("stops accepting connections", async () => {
        const srv = await startTestServer(repo);
        await srv.close();
        await expect(fetch(`${srv.url}/api/diff`)).rejects.toThrow();
    });

    test("cuts a half-sent request that is still open", async () => {
        const srv = await startTestServer(repo);
        const socket = connect(srv.port, "127.0.0.1");
        socket.on("error", () => {});
        await once(socket, "connect");
        socket.write("GET /api/hub HTTP/1.1\r\nHost: 127");
        // Let the server accept the connection before it shuts down.
        await (await fetch(`${srv.url}/api/hub`)).text();
        const closed = once(socket, "close");
        await srv.close();
        await closed;
    });
});

describe("hub server", () => {
    let hubRoot: string;
    let otherRoot: string;
    let plainDir: string;
    let server: StartedServer;
    let base: string;
    const cleanup: string[] = [];

    beforeAll(async () => {
        hubRoot = await makeRepo();
        otherRoot = await makeRepo();
        plainDir = await makeTmpDir();
        cleanup.push(hubRoot, otherRoot, plainDir);

        const registry = new HubRegistry();
        registry.register(hubRoot, "hub-client", { isHub: true });
        server = await startServer({
            port: 0,
            version: "0.0.0-test",
            hubId: "hub-test-1",
            registry,
        });
        base = server.url;
    });

    afterAll(async () => {
        await server.close();
        await Promise.all(cleanup.map(cleanupDir));
    });

    const postJson = (pathname: string, body: unknown, headers: Record<string, string> = {}) =>
        fetch(`${base}${pathname}`, {
            method: "POST",
            headers: { "content-type": "application/json", ...headers },
            body: JSON.stringify(body),
        });

    test("/api/hub identifies the app", async () => {
        const res = await fetch(`${base}/api/hub`);
        expect(res.status).toBe(200);
        const identity = (await res.json()) as HubIdentity;
        expect(identity.app).toBe("prettydiff");
        expect(identity.version).toBe("0.0.0-test");
        expect(identity.hubId).toBe("hub-test-1");
    });

    test("register adds a git repo with a path-stable id", async () => {
        const res = await postJson("/api/hub/register", { repoRoot: otherRoot, clientId: "c1" });
        expect(res.status).toBe(200);
        const body = (await res.json()) as RegisterResponse;
        expect(body.repo.id).toBe(repoIdFor(otherRoot));
        expect(body.repo.repoRoot).toBe(otherRoot);

        const repos = (await (await fetch(`${base}/api/hub/repos`)).json()) as HubReposResponse;
        expect(repos.repos).toHaveLength(2);
        expect(repos.repos[0].isHub).toBe(true);
        expect(repos.repos[0].repoRoot).toBe(hubRoot);
        expect(repos.repos.every((repo) => typeof repo.branch === "string")).toBe(true);
    });

    test("registering through a symlinked path dedupes to the same id", async () => {
        const link = path.join(os.tmpdir(), `prettydiff-link-${Date.now()}`);
        await symlink(otherRoot, link);
        cleanup.push(link);
        const res = await postJson("/api/hub/register", { repoRoot: link, clientId: "c2" });
        expect(res.status).toBe(200);
        const body = (await res.json()) as RegisterResponse;
        expect(body.repo.id).toBe(repoIdFor(otherRoot));
    });

    test("register rejects a non-git directory", async () => {
        const res = await postJson("/api/hub/register", { repoRoot: plainDir, clientId: "c3" });
        expect(res.status).toBe(400);
    });

    test("register rejects malformed bodies", async () => {
        const res = await postJson("/api/hub/register", { nope: true });
        expect(res.status).toBe(400);
    });

    test("heartbeat: 200 for a known pair, 404 for unknown", async () => {
        const repoId = repoIdFor(otherRoot);
        expect((await postJson("/api/hub/heartbeat", { repoId, clientId: "c1" })).status).toBe(200);
        expect((await postJson("/api/hub/heartbeat", { repoId, clientId: "ghost" })).status).toBe(
            404,
        );
    });

    test("unregister is idempotent", async () => {
        const body = { repoId: "nope", clientId: "ghost" };
        expect((await postJson("/api/hub/unregister", body)).status).toBe(200);
        expect((await postJson("/api/hub/unregister", body)).status).toBe(200);
    });

    test("mutating endpoints reject foreign Host headers", async () => {
        const res = await postJson(
            "/api/hub/register",
            { repoRoot: otherRoot, clientId: "c9" },
            { host: "evil.example.com" },
        );
        expect(res.status).toBe(403);
    });

    test.each([
        ["POST", "/api/hub/register"],
        ["POST", "/api/hub/heartbeat"],
        ["POST", "/api/hub/unregister"],
        ["POST", "/api/comments/import"],
        ["POST", "/api/comments"],
        ["PATCH", "/api/comments/some-id"],
        ["DELETE", "/api/comments/some-id"],
        ["POST", "/api/not-a-route"],
    ])("%s %s rejects anything but a JSON media type", async (method, route) => {
        for (const type of [
            undefined,
            "text/plain",
            "application/x-www-form-urlencoded",
            "text/plain; application/json",
            "multipart/form-data; boundary=application/json",
            "text/plain, application/json",
            "application/jsonp",
            "; application/json",
        ]) {
            const res = await fetch(base + route, {
                method,
                headers: type ? { "content-type": type } : {},
                body: new TextEncoder().encode(
                    JSON.stringify({ repoRoot: otherRoot, clientId: "c9" }),
                ),
            });
            expect(res.status, `content-type: ${type}`).toBe(415);
            expect(await res.json()).toEqual({ error: "expected application/json" });
        }
    });

    test.each([
        "application/json; charset=utf-8",
        "application/json ; charset=utf-8",
        "Application/JSON",
    ])("accepts the JSON content type %s", async (type) => {
        const res = await postJson(
            "/api/hub/unregister",
            { repoId: "nope", clientId: "ghost" },
            { "content-type": type },
        );
        expect(res.status).toBe(200);
    });

    test("/api/diff without repo serves the hub repo", async () => {
        const res = await fetch(`${base}/api/diff`);
        expect(res.status).toBe(200);
        const payload = (await res.json()) as { repoRoot: string };
        expect(payload.repoRoot).toBe(hubRoot);
    });

    test("/api/diff resolves a registered repo id", async () => {
        const res = await fetch(`${base}/api/diff?repo=${repoIdFor(otherRoot)}`);
        expect(res.status).toBe(200);
        const payload = (await res.json()) as { repoRoot: string };
        expect(payload.repoRoot).toBe(otherRoot);
    });

    test("/api/diff rejects an unknown repo id with 404", async () => {
        const res = await fetch(`${base}/api/diff?repo=doesnotexist`);
        expect(res.status).toBe(404);
    });

    test("binding an occupied port rejects with EADDRINUSE", async () => {
        const registry = new HubRegistry();
        registry.register(hubRoot, "hub-client-2", { isHub: true });
        expect(
            startServer({
                port: server.port,
                version: "0.0.0-test",
                hubId: "hub-test-2",
                registry,
            }),
        ).rejects.toMatchObject({ code: "EADDRINUSE" });
    });
});
