export type PersonState = "pending" | "approved" | "disabled";
export interface Person {
    id: string;
    displayName: string;
    email: string;
    state: PersonState;
    role: "owner" | "member" | "viewer";
    googleSub: string | null;
    createdAt: string;
    lastSeenAt: string | null;
}
export interface PeopleStore {
    get(id: string): Person | undefined;
    bySub(sub: string): Person | undefined;
    list(): Person[];
    /** A new person, pending, as a member. */
    create(p: {
        displayName: string;
        email: string;
        googleSub: string | null;
    }, at: Date): Person;
    setState(id: string, state: PersonState): void;
    /** Binds (or with null, removes) the Google account of a person. */
    setSub(id: string, sub: string | null, email?: string): void;
    seen(id: string, at: Date): void;
    close(): void;
}
export declare const OWNER_ID = "owner";
export declare function openSqlitePeople(dataDir: string, workspaceId: string, now: Date): PeopleStore;
