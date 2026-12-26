import { afterEach, beforeEach, expect, test } from "bun:test";

import { act, render, screen, waitFor } from "@testing-library/react";

import App from "./App";

import type { RepoInfo } from "./lib/types";

const originalFetch = globalThis.fetch;
const originalUrl = location.href;
const hub: RepoInfo = { id: "a", repoRoot: "/tmp/hub-repo", isHub: true };
const other: RepoInfo = { id: "b", repoRoot: "/tmp/other-repo" };

function setUrl(url: string) {
    (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(url);
}

function repoList(...repos: RepoInfo[]) {
    return Response.json({ hubId: "hub", repos });
}

// `repos` answers each /api/hub/repos request in turn, then repeats the last answer.
function mockServer(...repos: Array<() => Promise<Response> | Response>) {
    globalThis.fetch = (async (input) => {
        const url = new URL(String(input), "http://localhost");
        if (url.pathname === "/api/hub/repos") {
            const answer = repos.length > 1 ? repos.shift()! : repos[0]!;
            return answer();
        }
        if (url.pathname === "/api/comments") return Response.json({ revision: 0, comments: {} });
        const id = url.searchParams.get("repo") ?? hub.id;
        const repo = [hub, other].find((candidate) => candidate.id === id)!;
        return Response.json({
            repoRoot: repo.repoRoot,
            branch: "main",
            files: [],
            target: "working-tree",
            branches: [],
            head: "abc123",
            generatedAt: "2026-09-11T00:00:00Z",
        });
    }) as typeof fetch;
}

function open(search: string) {
    setUrl(`http://localhost/${search}`);
    render(<App />);
}

async function expectRepo(repo: RepoInfo) {
    await waitFor(() =>
        expect(screen.getByRole("combobox", { name: "Repository" })).toHaveTextContent(
            repo.repoRoot.slice("/tmp/".length),
        ),
    );
    expect(location.search).toBe(`?repo=${repo.id}`);
}

beforeEach(() => localStorage.clear());
afterEach(() => {
    globalThis.fetch = originalFetch;
    setUrl(originalUrl);
});

test("opens the repo named in the URL", async () => {
    mockServer(() => repoList(hub, other));
    open("?repo=b");
    await expectRepo(other);
});

for (const search of ["", "?repo=gone"]) {
    test(`opens the hub repo for "/${search}"`, async () => {
        mockServer(() => repoList(hub, other));
        open(search);
        await expectRepo(hub);
    });
}

test("keeps the repo in the URL when the first repo list fails", async () => {
    mockServer(
        () => new Response(null, { status: 503 }),
        () => repoList(hub, other),
    );
    open("?repo=b");
    await screen.findByText("No changes");
    expect(location.search).toBe("?repo=b");
    act(() => void window.dispatchEvent(new Event("focus")));
    await expectRepo(other);
});

test("keeps the repo in the URL when a focus refresh answers first", async () => {
    let answerFirst!: (response: Response) => void;
    mockServer(
        () => new Promise((resolve) => (answerFirst = resolve)),
        () => repoList(hub, other),
    );
    open("?repo=b");
    act(() => void window.dispatchEvent(new Event("focus")));
    await expectRepo(other);
    await act(async () => answerFirst(repoList(hub, other)));
    await expectRepo(other);
});

test("keeps the current list when a later refresh fails", async () => {
    mockServer(
        () => repoList(hub, other),
        () => new Response(null, { status: 503 }),
    );
    open("?repo=b");
    await expectRepo(other);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await expectRepo(other);
});

test("moves to the hub repo when the open repo is gone", async () => {
    mockServer(
        () => repoList(hub, other),
        () => repoList(hub),
    );
    open("?repo=b");
    await expectRepo(other);
    act(() => void window.dispatchEvent(new Event("focus")));
    await expectRepo(hub);
});
