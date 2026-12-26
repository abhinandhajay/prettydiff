export type {
    CommentLineType,
    CommentMap,
    CommentSide,
    CommentSnapshot,
    DiffComment,
    DiffPayload,
    ParsedFile,
    FileStatus,
    RepoInfo,
    HubIdentity,
    HubReposResponse,
} from "../../cli/types";

import type { DiffComment } from "../../cli/types";

export type DraftLine = Pick<
    DiffComment,
    "filePath" | "side" | "lineNumber" | "lineType" | "lineText"
>;
