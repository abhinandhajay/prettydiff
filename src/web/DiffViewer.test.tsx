import { afterEach, beforeEach, expect, test } from "bun:test";

import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
    waitForElementToBeRemoved,
} from "@testing-library/react";

import { DiffViewer } from "./DiffViewer";

import type { DiffPayload } from "./lib/types";

const originalFetch = globalThis.fetch;
const props = {
    repos: [],
    onRepoChange: () => {},
    refreshRepos: () => {},
    onUnknownRepo: () => {},
    reconnecting: false,
};
const payload: DiffPayload = {
    repoRoot: "/tmp/recovery-repo",
    branch: "main",
    files: [],
    target: "working-tree",
    branches: [],
    head: "abc123",
    generatedAt: "2026-09-11T00:00:00Z",
};

function json(body: unknown) {
    return Response.json(body);
}

function mockDiff(
    diff: () => Promise<Response> | Response,
    comments: (init?: RequestInit) => Response = () => json({ revision: 0, comments: {} }),
) {
    globalThis.fetch = (async (input, init) =>
        String(input).startsWith("/api/diff") ? diff() : comments(init)) as typeof fetch;
}

beforeEach(() => localStorage.clear());
afterEach(() => {
    globalThis.fetch = originalFetch;
});

test("retries an initial failure, shows loading, and allows another retry after failure", async () => {
    let calls = 0;
    let resolve!: (response: Response) => void;
    mockDiff(() => {
        calls++;
        if (calls === 1) return new Response(null, { status: 500 });
        if (calls === 2) return new Promise((done) => (resolve = done));
        return json(payload);
    });
    render(<DiffViewer {...props} />);
    await screen.findByText("Couldn't load diff");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByText("Couldn't load diff")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    await act(async () => resolve(new Response(null, { status: 503 })));
    await screen.findByText("fetch /api/diff failed: 503");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("No changes");
    expect(screen.queryByText("Couldn't load diff")).not.toBeInTheDocument();
    expect(calls).toBe(3);
});

test("recovers an initial failure when the hub reconnects", async () => {
    let calls = 0;
    mockDiff(() => (++calls === 1 ? new Response(null, { status: 500 }) : json(payload)));
    const { rerender } = render(<DiffViewer {...props} />);
    await screen.findByText("Couldn't load diff");
    rerender(<DiffViewer {...props} reconnecting />);
    expect(calls).toBe(1);
    rerender(<DiffViewer {...props} />);
    await screen.findByText("No changes");
    expect(screen.queryByText("Couldn't load diff")).not.toBeInTheDocument();
    expect(calls).toBe(2);
});

for (const staleStatus of [200, 500, 404]) {
    test(`ignores stale ${staleStatus} responses after reconnect recovery`, async () => {
        let calls = 0;
        let unknownRepos = 0;
        let resolve!: (response: Response) => void;
        mockDiff(() => {
            calls++;
            if (calls === 1) return new Response(null, { status: 500 });
            if (calls === 2) return new Promise((done) => (resolve = done));
            return json(payload);
        });
        const stableProps = { ...props, onUnknownRepo: () => unknownRepos++ };
        const { rerender } = render(<DiffViewer {...stableProps} />);
        await screen.findByText("Couldn't load diff");
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        rerender(<DiffViewer {...stableProps} reconnecting />);
        rerender(<DiffViewer {...stableProps} />);
        await screen.findByText("No changes");
        await act(async () =>
            resolve(
                staleStatus === 200
                    ? json({ ...payload, repoRoot: "/tmp/stale-repo" })
                    : new Response(null, { status: staleStatus }),
            ),
        );
        expect(screen.queryByText("Couldn't load diff")).not.toBeInTheDocument();
        expect(screen.queryByText("stale-repo")).not.toBeInTheDocument();
        expect(unknownRepos).toBe(0);
        expect(calls).toBe(3);
    });
}

test("ignores an outstanding failure after unmount", async () => {
    let resolve!: (response: Response) => void;
    let unknownRepos = 0;
    mockDiff(() => new Promise((done) => (resolve = done)));
    const { unmount } = render(<DiffViewer {...props} onUnknownRepo={() => unknownRepos++} />);
    await waitFor(() => expect(resolve).toBeDefined());
    unmount();
    await act(async () => resolve(new Response(null, { status: 404 })));
    expect(unknownRepos).toBe(0);
});

test("loads the working tree once when a saved branch target has no ref", async () => {
    localStorage.setItem("prettydiff:target", '"branch"');
    const urls: string[] = [];
    globalThis.fetch = (async (input) => {
        const url = String(input);
        if (!url.startsWith("/api/diff")) return json({ revision: 0, comments: {} });
        urls.push(url);
        return json(payload);
    }) as typeof fetch;
    render(<DiffViewer {...props} />);
    await screen.findByText("No changes");
    expect(urls).toEqual(["/api/diff?target=working-tree"]);
});

async function largeDiffPrepared() {
    await screen.findByText("Preparing large diff");
    await waitForElementToBeRemoved(() => screen.queryByText("Preparing large diff"), {
        timeout: 5000,
    });
}

test("shows a second large diff that shares files with the first", async () => {
    let calls = 0;
    const contents = "changed\n".repeat(6000);
    mockDiff(() => {
        calls++;
        return json({
            ...payload,
            branches: [{ name: "main", current: true }],
            files: [
                {
                    path: "big.txt",
                    status: "added",
                    additions: 6000,
                    deletions: 0,
                    rawPatch: `@@ -0,0 +1,6000 @@\n${contents.replace(/^(?=.)/gm, "+")}`,
                    oldContents: "",
                    newContents: contents,
                },
            ],
        });
    });
    render(<DiffViewer {...props} />);
    await largeDiffPrepared();

    fireEvent.click(screen.getByRole("radio", { name: /relative to a base branch/ }));
    await largeDiffPrepared();
    expect(calls).toBe(2);
}, 15_000);

test("empty diffs keep outdated comments accessible and deletable", async () => {
    let deleted = false;
    const stored = {
        id: "stored",
        filePath: "a.ts",
        side: "additions",
        lineNumber: 1,
        lineType: "change-addition",
        lineText: "changed",
        body: "Review this change",
        createdAt: 1,
        stale: true,
    };
    mockDiff(
        () => json(payload),
        (init) => {
            if (init?.method === "DELETE") deleted = true;
            return json(
                deleted
                    ? { revision: 2, comments: {} }
                    : { revision: 1, comments: { "a.ts": [stored] } },
            );
        },
    );
    render(<DiffViewer {...props} />);
    await screen.findByText("Selected diff has no changes.");
    fireEvent.click(screen.getByRole("radio", { name: "Show comments" }));
    const comment = await screen.findByText("Review this change");
    expect(screen.getByText("outdated")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Delete comment"));
    await waitForElementToBeRemoved(comment);
    expect(deleted).toBe(true);
    expect(screen.getByText("Selected diff has no changes.")).toBeInTheDocument();
});
