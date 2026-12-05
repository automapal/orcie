/** A turn the provider ended with its own structured error code (P0b); any other failure is a plain Error. */
export class ProviderTurnError extends Error {
    code;
    constructor(message, code) {
        super(message);
        this.code = code;
    }
}
