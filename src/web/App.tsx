import { ConnectionBanner } from "@/components/ConnectionBanner";
import { EmptyState } from "@/components/EmptyState";
import { HeaderShell } from "@/components/Header";
import { DiffViewer } from "@/DiffViewer";
import { fetchRepos } from "@/lib/fetchRepos";
import { repoBasename } from "@/lib/format";
import { useHubConnection } from "@/lib/useHubConnection";
import { useCallback, useEffect, useRef, useState } from "react";

import type { RepoInfo } from "@/lib/types";

type RepoListState =
    | { kind: "loading" }
    // The first repo list request failed: show the hub's own repo, without the
    // dropdown and with unscoped storage keys, until a later refresh succeeds.
    | { kind: "unavailable" }
    | { kind: "ready"; hubId: string; repos: RepoInfo[] };

function repoIdFromUrl(): string | null {
    return new URLSearchParams(window.location.search).get("repo");
}

function writeRepoIdToUrl(id: string): void {
    const url = new URL(window.location.href);
    url.searchParams.set("repo", id);
    history.replaceState(null, "", url);
}

export default function App() {
    const [repoList, setRepoList] = useState<RepoListState>({ kind: "loading" });
    const [selectedRepoId, setSelectedRepoId] = useState<string | undefined>(undefined);
    const [bannerNote, setBannerNote] = useState<string | null>(null);
    const selectedRepoIdRef = useRef(selectedRepoId);

    const selectRepo = useCallback((id: string) => {
        selectedRepoIdRef.current = id;
        setSelectedRepoId(id);
        writeRepoIdToUrl(id);
    }, []);

    const refreshRepos = useCallback(
        (opts: { noteSwitch?: boolean } = {}) => {
            fetchRepos()
                .then((res) => {
                    setRepoList({ kind: "ready", hubId: res.hubId, repos: res.repos });
                    const current = selectedRepoIdRef.current;
                    const wanted = current ?? repoIdFromUrl();
                    // The hub's own repo is first in the list.
                    const next = res.repos.find((repo) => repo.id === wanted) ?? res.repos[0];
                    if (!next || next.id === current) return;
                    if (current && opts.noteSwitch) {
                        setBannerNote(`switched to ${repoBasename(next.repoRoot)}`);
                    }
                    selectRepo(next.id);
                })
                .catch(() => {
                    // Keep the last known list; the connection banner covers a dead server.
                    setRepoList((list) =>
                        list.kind === "loading" ? { kind: "unavailable" } : list,
                    );
                });
        },
        [selectRepo],
    );

    useEffect(() => {
        refreshRepos();
        const onFocus = () => refreshRepos();
        window.addEventListener("focus", onFocus);
        return () => window.removeEventListener("focus", onFocus);
    }, [refreshRepos]);

    const onHubChanged = useCallback(() => refreshRepos({ noteSwitch: true }), [refreshRepos]);
    const status = useHubConnection(
        repoList.kind === "ready" ? repoList.hubId : null,
        onHubChanged,
    );

    const [prevStatus, setPrevStatus] = useState(status);
    if (status !== prevStatus) {
        setPrevStatus(status);
        if (status === "connected") setBannerNote(null);
    }

    if (repoList.kind === "loading") {
        return (
            <div className="bg-background flex h-screen flex-col overflow-hidden">
                <HeaderShell />
                <div className="relative min-h-0 flex-1">
                    <EmptyState kind="loading" title="Loading…" />
                </div>
            </div>
        );
    }

    return (
        <>
            <DiffViewer
                key={selectedRepoId ?? "local"}
                repoId={selectedRepoId}
                repos={repoList.kind === "ready" ? repoList.repos : []}
                onRepoChange={selectRepo}
                refreshRepos={refreshRepos}
                onUnknownRepo={onHubChanged}
                reconnecting={status === "reconnecting"}
            />
            <ConnectionBanner status={status} note={bannerNote} />
        </>
    );
}
