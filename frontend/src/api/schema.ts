/**
 * Generated from the backend's OpenAPI document. Do not edit by hand.
 *
 * Regenerate with `npm run api:generate`; `npm run api:check` fails when this
 * file and the backend disagree.
 *
 * This is the transport layer — the shape the server actually sends. The
 * domain model the app is written against is `src/types.ts`, which is written
 * by hand and keeps the comments explaining why it is shaped as it is.
 */
export interface paths {
    "/work": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Work */
        get: operations["get_work_work_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /** AnalysisPoint */
        AnalysisPoint: {
            /** Id */
            id: string;
            /** Title */
            title: string;
            /** Body */
            body: string;
            /** Evidence */
            evidence: string;
        };
        /** Beat */
        Beat: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            range: components["schemas"]["BeatTextRange"] | null;
            /** Color */
            color: string;
            /** Tailfollowing */
            tailFollowing: boolean;
        };
        /** BeatTextRange */
        BeatTextRange: {
            /** Start */
            start: number;
            /** End */
            end: number;
        };
        /** CandidateVersion */
        CandidateVersion: {
            /** Id */
            id: string;
            /** Label */
            label: string;
            /** Text */
            text: string;
        };
        /** Chapter */
        Chapter: {
            /** Id */
            id: string;
            /** Volumeid */
            volumeId: string | null;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Wordcount */
            wordCount: number;
            /** Version */
            version: number;
            /** Timepointid */
            timePointId: string | null;
            /** Beats */
            beats: components["schemas"]["Beat"][];
            /** Text */
            text: string;
        };
        /** Concept */
        Concept: {
            /** Description */
            description: string;
            /** Snapshots */
            snapshots: {
                [key: string]: string;
            };
            /** Existsfrom */
            existsFrom: string | null;
            /** Existsuntil */
            existsUntil: string | null;
            /** Id */
            id: string;
            /** Title */
            title: string;
            /** Type */
            type: string;
        };
        /** ContextItem */
        ContextItem: {
            /** Id */
            id: string;
            /**
             * Kind
             * @enum {string}
             */
            kind: "focus" | "neighbor" | "retrieval" | "setting" | "material" | "plan";
            /** Title */
            title: string;
            /** Excerpt */
            excerpt: string;
            /** Included */
            included: boolean;
        };
        /** HTTPValidationError */
        HTTPValidationError: {
            /** Detail */
            detail?: components["schemas"]["ValidationError"][];
        };
        /** Material */
        Material: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Usewhen */
            useWhen: string;
            /** Body */
            body: string;
        };
        /** NarrativePoint */
        NarrativePoint: {
            /** Chapterid */
            chapterId: string;
            /** Beatid */
            beatId: string | null;
        };
        /** PlanNode */
        PlanNode: {
            /** Id */
            id: string;
            /** Lineid */
            lineId: string;
            /** Parentid */
            parentId: string | null;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Body */
            body: string;
            /** Textrefs */
            textRefs: components["schemas"]["TextRef"][];
            /** Timepointid */
            timePointId: string | null;
        };
        /** Relation */
        Relation: {
            /** Description */
            description: string;
            /** Snapshots */
            snapshots: {
                [key: string]: string;
            };
            /** Existsfrom */
            existsFrom: string | null;
            /** Existsuntil */
            existsUntil: string | null;
            /** Id */
            id: string;
            /** Aid */
            aId: string;
            /** Bid */
            bId: string;
            /** Type */
            type: string;
            /** Directed */
            directed: boolean;
        };
        /** Revision */
        Revision: {
            /** Id */
            id: string;
            /** At */
            at: string;
            /** Source */
            source: string;
            /** Summary */
            summary: string;
            /** Bookmark */
            bookmark: string | null;
        };
        /** StoryLine */
        StoryLine: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Color */
            color: string;
        };
        /** TextRef */
        TextRef: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            from: components["schemas"]["NarrativePoint"];
            to: components["schemas"]["NarrativePoint"];
            /** Timepointid */
            timePointId: string | null;
        };
        /** ThreadEntry */
        ThreadEntry: {
            /** Id */
            id: string;
            /**
             * Role
             * @enum {string}
             */
            role: "author" | "assistant";
            /**
             * Kind
             * @enum {string}
             */
            kind: "note" | "candidate" | "analysis";
            /** Text */
            text: string;
        };
        /** TimeNode */
        TimeNode: {
            /** Id */
            id: string;
            /** Parentid */
            parentId: string | null;
            /** Position */
            position: number;
            /**
             * Kind
             * @enum {string}
             */
            kind: "point" | "folder";
            /** Title */
            title: string;
            /** Description */
            description: string;
        };
        /** ValidationError */
        ValidationError: {
            /** Location */
            loc: (string | number)[];
            /** Message */
            msg: string;
            /** Error Type */
            type: string;
            /** Input */
            input?: unknown;
            /** Context */
            ctx?: Record<string, never>;
        };
        /** Volume */
        Volume: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
        };
        /** Work */
        Work: {
            /** Title */
            title: string;
            /** Packagename */
            packageName: string;
            /** Revision */
            revision: number;
            /** Volumes */
            volumes: components["schemas"]["Volume"][];
            /** Chapters */
            chapters: components["schemas"]["Chapter"][];
            /** Timenodes */
            timeNodes: components["schemas"]["TimeNode"][];
            /** Lines */
            lines: components["schemas"]["StoryLine"][];
            /** Nodes */
            nodes: components["schemas"]["PlanNode"][];
            /** Concepts */
            concepts: components["schemas"]["Concept"][];
            /** Relations */
            relations: components["schemas"]["Relation"][];
            /** Materials */
            materials: components["schemas"]["Material"][];
            /** Revisions */
            revisions: components["schemas"]["Revision"][];
            /** Context */
            context: components["schemas"]["ContextItem"][];
            /** Candidates */
            candidates: components["schemas"]["CandidateVersion"][];
            /** Analysis */
            analysis: components["schemas"]["AnalysisPoint"][];
            /** Thread */
            thread: components["schemas"]["ThreadEntry"][];
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    get_work_work_get: {
        parameters: {
            query?: {
                /** @description Path to a .navelstar package */
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Work"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
}
