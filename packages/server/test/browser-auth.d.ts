/** Signs in as the owner; with `enroll`, sets up 2FA and returns the session that passed it (the browser routes need one). */
export declare function ownerSession(url: string, dir: string, enroll: boolean): Promise<{
    cookie: string;
    csrf: string;
}>;
export declare const keyPath: () => string;
