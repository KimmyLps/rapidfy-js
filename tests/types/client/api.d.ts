// Client for Client test, written by rapidfy-js. Changes to this file get lost.

/** Schemas that the documentation names. */
export interface Schemas {
    Error: {
        status?: 'error';
        code?: number;
        message?: string;
        errors?: Record<string, Array<string>>;
    };
    Pet: {
        name: string;
        parent?: Schemas['Pet'] | null;
        'fur-color'?: 'black' | 'cat\'s' | 3;
    };
    /** With an age */
    'Strict.Pet': Schemas['Pet'] & {
        age?: number | null;
    };
}

export interface Api {
    get: {
        /** List orders */
        '/orders': {
            input: {
                query?: {
                    status?: 'open' | 'paid';
                    page?: number;
                    tags?: Array<'a' | 'b'>;
                };
            };
            output: {
                total: number;
                data?: Array<{
                    id: number;
                    note?: string | null;
                }>;
            };
        };
        '/files/:name': {
            input: {
                params: {
                    name: string | number;
                };
            };
            output: any;
        };
        '/tree/:path': {
            input: {
                params: {
                    path: string | number;
                };
            };
            output: any;
        };
        '/pets': {
            input: {};
            output: Schemas['Pet'];
        };
        '/picture': {
            input: {};
            output: any;
        };
    };
    post: {
        /**
         * Create an order
         * Ends the comment? * / No.
         */
        '/orders': {
            input: {
                body: {
                    items: Array<{
                        sku: string;
                        quantity?: number;
                    }>;
                    password?: string;
                    password_confirmation?: string;
                    customer: {
                        email: string;
                    };
                };
            };
            output: {
                id: number;
            };
        };
        '/payments': {
            input: {
                /** A random value per operation, such as a UUID. Repeat it when you send the same request again. */
                headers: IdempotencyHeaders;
                body: {
                    amount: number;
                };
            };
            output: any;
        };
        '/drafts': {
            input: {};
            output: any;
        };
    };
    put: {
        '/photos/:id': {
            input: {
                params: {
                    id: string | number;
                };
                body: {
                    title: string;
                    files: Array<Blob>;
                    count?: number;
                } | FormData;
            };
            output: any;
        };
    };
    patch: {
        '/text': {
            input: {
                body?: string;
            };
            output: string;
        };
    };
    delete: {
        '/orders/:id': {
            input: {
                params: {
                    id: number;
                };
            };
            output: undefined;
        };
    };
}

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
