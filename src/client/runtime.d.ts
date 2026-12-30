export interface ClientOptions {
    /** Where the API is, e.g. 'https://api.example.com'. By default, the site of the page. */
    baseUrl?: string;
    /** Sent with every request. A function is called for each one, e.g. to read the current token. */
    headers?: RequestInit['headers'] | (() => RequestInit['headers'] | Promise<RequestInit['headers']>);
    /** 'include' sends cookies to an API on another site. */
    credentials?: RequestInit['credentials'];
    /** Replaces fetch(), e.g. to refresh a login and try again. */
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

export interface CallOptions {
    headers?: RequestInit['headers'];
    /** Stops the request, e.g. AbortSignal.timeout(5000). */
    signal?: AbortSignal;
}

/** The route does its work once for each key, so every call needs one, e.g. crypto.randomUUID(). */
export type IdempotencyHeaders = { 'Idempotency-Key': string } | { 'idempotency-key': string } | Headers | Array<[string, string]>;

/** What a route takes: { params, query, body }. */
export type Input<Method extends keyof Api, Path extends keyof Api[Method]> = Api[Method][Path] extends { input: infer I } ? I : never;
/** What a route answers. */
export type Output<Method extends keyof Api, Path extends keyof Api[Method]> = Api[Method][Path] extends { output: infer O } ? O : never;

/** The input can be left out when nothing in it is required. */
type Args<I> = {} extends I ? [input?: I & CallOptions] : [input: I & CallOptions];

export type Client = {
    [Method in keyof Api]: <Path extends keyof Api[Method]>(path: Path, ...args: Args<Input<Method, Path>>) => Promise<Output<Method, Path>>;
};

/** The functions return the data of the answer, or throw an ApiError. */
export function createClient(options?: ClientOptions): Client;

/** An answer with an error status. */
export class ApiError extends Error {
    readonly status: number;
    readonly body: any;
    /** Messages by field, when the validation failed. */
    readonly errors: Record<string, string[]>;
}
