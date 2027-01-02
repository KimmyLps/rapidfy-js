/// <reference types="node" />

import { IncomingMessage, Server, ServerResponse } from 'http';
import { ListenOptions } from 'net';
import { Duplex, Readable } from 'stream';

export = rapidfyJs;

declare function rapidfyJs(options?: rapidfyJs.ApplicationOptions): rapidfyJs.Application;

declare namespace rapidfyJs {
    // ------------------------------------------------------------ Handlers

    export type Awaitable<T> = T | Promise<T>;

    /** Continues with the next handler. Pass an error to stop, or 'route' to skip to the next matching route. */
    export type Next = (err?: unknown) => Promise<void> | undefined;

    export type ParamName<S extends string> = S extends `${infer Name}(${string}` ? Name
        : S extends `${infer Name}?` ? Name
            : S extends `${infer Name}.${string}` ? Name
                : S extends `${infer Name}-${string}` ? Name : S;

    /** Parameter names read from the path: '/users/:id' gives { id: string }. */
    export type PathParams<Path> = Path extends string
        ? string extends Path ? Record<string, string>
            : Path extends `${string}:${infer Rest}`
                ? Rest extends `${infer Name}/${infer Tail}`
                    ? { [K in ParamName<Name>]: string } & PathParams<`/${Tail}`>
                    : { [K in ParamName<Rest>]: string }
                : Path extends `${string}*` ? { '*': string } : {}
        : Record<string, string>;

    export type Handler<Params = any, Valid = AnyValid> = (req: Request<Params, Valid>, res: Response, next: Next) => unknown;
    export type ErrorHandler = (err: any, req: Request, res: Response, next: Next) => unknown;
    export type Handlers<Params = any, Valid = AnyValid> = Array<Handler<Params, Valid> | Array<Handler<Params, Valid>>>;

    // ------------------------------------------------------------ Validation

    export interface RuleContext { data: any; field: string; req: Request }
    export type CustomRule = (value: any, context: RuleContext) => boolean | string;
    /** 'required|string|max:255', or an array when a rule itself contains "|". */
    export type Rule = string | RegExp | CustomRule | ReadonlyArray<string | RegExp | CustomRule>;
    export type Rules = Record<string, Rule>;

    export interface RouteSchema { params?: Rules; query?: Rules; body?: Rules }

    /**
     * The checked data that rules give: { id: 'required|integer', note: 'string' } gives { id: number; note?: string }.
     * Rules in a constant of their own need `as const`; without it, the values are `any`.
     */
    export type Infer<R> = types.Fields<R>;
    /** The type of `req.valid` for a route's schema. */
    export type InferSchema<S> = RouteSchema extends S ? AnyValid : { -readonly [Section in keyof S]-?: Infer<NonNullable<S[Section]>> };
    export interface AnyValid { params?: any; query?: any; body?: any }

    /** How Infer reads the rules. Not meant to be used directly. */
    namespace types {
        type Simplify<T> = { [K in keyof T]: T[K] } & {};
        type Trim<S extends string> = S extends ` ${infer T}` ? Trim<T> : S extends `${infer T} ` ? Trim<T> : S;
        type Split<S extends string, By extends string> = S extends `${infer First}${By}${infer Rest}` ? Trim<First> | Split<Rest, By> : Trim<S>;

        /** The rules of a field as a union of texts: 'required' | 'max:5'. */
        type RulesOf<R> = R extends string ? Split<R, '|'> : R extends readonly (infer Item)[] ? RuleText<Item> : RuleText<R>;
        type RuleText<R> = R extends string ? Trim<R> : R extends RegExp ? 'regex' : 'custom';
        type NameOf<Text> = Text extends `${infer Name}:${string}` ? Trim<Name> : Text;
        type Has<Text, Name extends string> = Extract<NameOf<Text>, Name> extends never ? false : true;

        type Choices<Text> = Text extends `in:${infer List}` ? Split<List, ','> : never;
        type NumberChoice<Choice> = Choice extends `${infer N extends number}` ? N : never;
        /** JSON may also carry 1 or true for "in:1,true". */
        type AnyChoice<Choice> = Choice | NumberChoice<Choice> | (Choice extends 'true' ? true : Choice extends 'false' ? false : never);
        type OrElse<T, Fallback> = [T] extends [never] ? Fallback : T;

        type TextRule = 'string' | 'email' | 'url' | 'uuid' | 'ip' | 'alpha' | 'alpha_num' | 'date' | 'date_format' | 'regex';
        type Single<Text> =
            Has<Text, 'integer' | 'numeric'> extends true ? OrElse<NumberChoice<Choices<Text>>, number>
                : Has<Text, 'boolean'> extends true ? boolean
                    : Has<Text, TextRule> extends true ? OrElse<Choices<Text>, string>
                        : Has<Text, 'in'> extends true ? AnyChoice<Choices<Text>>
                            : Has<Text, 'object'> extends true ? Record<string, any> : any;
        type Value<Text> = string extends Text ? any
            : Has<Text, 'file' | 'mimes'> extends true ? (Has<Text, 'array'> extends true ? UploadedFile[] : UploadedFile | UploadedFile[])
                : Has<Text, 'array'> extends true ? Array<Has<Text, 'in'> extends true ? AnyChoice<Choices<Text>> : any> : Single<Text>;

        type Head<Key> = Key extends `${infer First}.${string}` ? First : Key;
        type Children<R, Key extends string> = { [K in keyof R as K extends `${Key}.${infer Rest}` ? Rest : never]: R[K] };
        type HasList<Path> = Path extends '*' | `*.${string}` | `${string}.*` | `${string}.*.${string}` ? true : false;
        /** Fields that are always there: the required ones, and objects with a required field. */
        type RequiredKeys<R> = { [K in keyof R]: HasList<K> extends true ? never : string extends R[K] ? never : 'required' extends RulesOf<R[K]> ? Head<K> : never }[keyof R];

        type Field<R, Key extends string> =
            | (keyof Children<R, Key> extends never ? Value<RulesOf<Own<R, Key>>>
                : '*' extends Head<keyof Children<R, Key>> ? Array<Field<Children<R, Key>, '*'>> : Fields<Children<R, Key>>)
            | ('nullable' extends (string extends RulesOf<Own<R, Key>> ? never : RulesOf<Own<R, Key>>) ? null : never);
        type Own<R, Key> = Key extends keyof R ? R[Key] : never;
        type Fields<R> = string extends keyof R ? any : Simplify<
            & { -readonly [K in keyof R as Extract<Head<K>, RequiredKeys<R>>]: Field<R, Head<K> & string> }
            & { -readonly [K in keyof R as Exclude<Head<K>, RequiredKeys<R>>]?: Field<R, Head<K> & string> }
        >;
    }

    export interface ValidationOptions {
        /** Texts by 'field.rule' or 'field'; may contain {field} and {param}. */
        messages?: Record<string, string>;
        /** Readable field names. */
        labels?: Record<string, string>;
        locale?: string;
    }
    export type ValidationResult<T = any> =
        | { error: false; validated: T; errors?: undefined; message?: undefined }
        | { error: true; errors: Record<string, string[]>; message: string; validated?: undefined };

    export interface RouteOptions<Schema extends RouteSchema = RouteSchema> {
        /** Checked before the handlers run; the clean values are in req.valid. */
        schema?: Schema & { [Unknown in Exclude<keyof Schema, keyof RouteSchema>]: never };
        summary?: string;
        description?: string;
        tags?: string[];
        operationId?: string;
        deprecated?: boolean;
        security?: Array<Record<string, string[]>>;
        requestBody?: object;
        responses?: Record<string | number, string | { description?: string; schema?: Rules | object; example?: unknown; [key: string]: unknown }>;
        /** Leave the route out of the documentation. */
        hidden?: boolean;
        /** Milliseconds until a request without an answer gets status 503. Replaces the limit of the application; 0 means none. */
        timeout?: number;
    }

    // ------------------------------------------------------------ Request and response

    export interface UploadedFile {
        fieldName: string;
        /** Name on the sender's computer. */
        filename: string;
        /** Type claimed by the sender. */
        mimetype: string;
        size: number;
        tempFilePath?: string;
        buffer?: Buffer;
    }

    export interface Request<Params = any, Valid = AnyValid> extends IncomingMessage {
        app: Application;
        params: Params;
        query: Record<string, any>;
        body: any;
        rawBody?: Buffer;
        files?: Record<string, UploadedFile | UploadedFile[] | any>;
        /** Data checked by the route's schema, with the types that its rules give. */
        valid: Valid;
        cookies: Record<string, string>;
        signedCookies: Record<string, string>;
        pathname: string;
        /** Whether the client asks for a WebSocket connection. */
        readonly isWebSocket: boolean;
        ip: string;
        protocol: 'http' | 'https';
        readonly secure: boolean;
        id?: string;
        /** Log lines of this request. Needs app.observe(). */
        log: Log;
        /** Times a step of this request. Needs app.observe(). */
        trace: Trace;
        /** Finds this request in traces and logs. Needs app.observe(). */
        readonly traceId: string;
        /** Aborted when the client leaves or the time limit is over. Pass it on to fetch() and other slow work. */
        signal: AbortSignal;
        /** The key of a request that idempotency() protects. */
        idempotencyKey?: string;
        /** What find() of apiKeys() has returned for the key of this request. */
        apiKey?: any;
        /** Set by receiveWebhook(). Keep the id, because the same webhook can come again. */
        webhook?: { id: string | null; timestamp: Date | null };
        /** Room for your own middleware, e.g. req.user. */
        [key: string]: any;

        get(name: string): string | undefined;
        accepts(type: string): boolean;
        bearerToken(): string | null;
        basicAuth(): { username: string; password: string } | null;
        validate<T = never, const R extends Rules = Rules>(sources: Source | Source[], rules: R, options?: ValidationOptions): ValidationResult<[T] extends [never] ? Infer<R> : T>;
    }
    export type Source = 'body' | 'params' | 'query';

    export interface SendFileOptions {
        /** Never serve files outside this folder. Use it for any path that comes from a client. */
        root?: string;
        /** Cache time in seconds. */
        maxAge?: number;
        immutable?: boolean;
        dotfiles?: 'ignore' | 'allow';
        headers?: Record<string, string>;
    }

    export interface CookieOptions {
        /** Lifetime in seconds. */
        maxAge?: number;
        expires?: Date;
        domain?: string;
        path?: string;
        secure?: boolean;
        httpOnly?: boolean;
        sameSite?: 'strict' | 'lax' | 'none';
        signed?: boolean;
    }

    export interface EventStream {
        readonly closed: boolean;
        readonly lastEventId: string | null;
        send(data: unknown, meta?: { event?: string; id?: string | number; retry?: number }): boolean;
        onClose(callback: () => void): this;
        close(): void;
    }

    export interface Response extends ServerResponse {
        status(code: number): this;
        set(name: string, value: string | number | readonly string[]): this;
        set(headers: Record<string, string | number | readonly string[]>): this;
        get(name: string): number | string | string[] | undefined;
        type(type: string): this;
        vary(name: string): this;
        send(data?: string | Uint8Array | Readable | object | number | boolean | null): this;
        json(data: unknown): this;
        sendStatus(code: number): this;
        redirect(url: string, status?: number): this;
        sendFile(filePath: string, options?: SendFileOptions): Promise<void>;
        download(filePath: string, fileName?: string, options?: SendFileOptions): Promise<void>;
        cookie(name: string, value: unknown, options?: CookieOptions): this;
        clearCookie(name: string, options?: CookieOptions): this;
        sse(options?: { heartbeat?: number }): EventStream;
    }

    // ------------------------------------------------------------ WebSocket

    export type SocketData = string | Uint8Array | ArrayBuffer | object | number | boolean | null;

    export interface Socket {
        /** The request that opened the connection. */
        readonly req: Request;
        readonly closed: boolean;
        readonly protocol: string;
        readonly rooms: ReadonlySet<string>;
        /** Text and bytes are sent as they are, everything else as JSON. False when the connection is closed. */
        send(data: SocketData): boolean;
        /** Text arrives as a string (or parsed, with `json: true`), bytes as a Buffer. */
        onMessage(callback: (data: any, info: { isBinary: boolean }) => unknown): this;
        onClose(callback: (code: number, reason: string) => unknown): this;
        join(room: string | number): this;
        leave(room: string | number): this;
        /** Sends to everyone else in the room and returns how many of them are connected to this process. */
        broadcast(room: string | number, data: SocketData): number;
        /** 1000, or a code of your own from 4000 to 4999. */
        close(code?: number, reason?: string): void;
        terminate(): void;
    }

    export interface Sockets extends Iterable<Socket> {
        /** Open connections of this process. */
        readonly size: number;
        /** Number of connections in a room, with use() those of all processes together. */
        count(room: string | number): number;
        /** Runs shortly after count(room) changed, in every process. Tell the clients of this one: in(room). */
        onCount(callback: (room: string, count: number) => unknown): this;
        /** Connections of this process in a room. */
        in(room: string | number): Socket[];
        /** Sends to everyone in the room and returns how many of them are connected to this process. */
        broadcast(room: string | number, data: SocketData, options?: { except?: Socket }): number;
        /**
         * Closes the connections of everyone in the room, with use() also in other processes, and returns how many
         * of them were connected to this process. The code is 1000, or one of your own from 4000 to 4999.
         */
        closeRoom(room: string | number, code?: number, reason?: string): number;
        /** Lets broadcasts reach other processes too. Call it once, before the application starts. */
        use(broker: SocketBroker): this;
    }

    /** Carries messages between the processes of an application. */
    export interface SocketBroker {
        /** Sends a message to every process. */
        publish(message: Buffer): unknown;
        /** Calls onMessage for every message, own ones included or not. Returns a function that stops it. */
        subscribe(onMessage: (message: Uint8Array) => void, onError: (err: unknown) => void): Awaitable<void | (() => unknown)>;
    }

    /** For app.sockets.use(). Takes a connected client of the `redis` or `ioredis` package and opens a second connection. */
    export function redisBroker(client: { publish(...args: any[]): any; duplicate(...args: any[]): any }, options?: {
        /** Applications that share a Redis server need different ones. Defaults to 'rapidfy:sockets'. */
        channel?: string;
        /** Milliseconds to wait for Redis when the application starts. Defaults to 5000. */
        timeout?: number;
    }): SocketBroker;

    export interface SocketOptions<Schema extends SocketSchema = SocketSchema> {
        /** Checked before the connection opens; the clean values are in req.valid. */
        schema?: Schema & { [Unknown in Exclude<keyof Schema, keyof SocketSchema>]: never };
        /** Websites that may connect. Defaults to the site itself; '*' allows all. */
        origin?: true | string | RegExp | Array<string | RegExp> | ((origin: string, req: Request) => Awaitable<boolean>);
        /** Subprotocols, best first. */
        protocols?: string | string[];
        /** Parse text messages as JSON. */
        json?: boolean;
        /** Largest message a client may send. Defaults to '1mb'. */
        maxPayload?: Size;
        /** Cut off a client once this much is waiting for it. Defaults to '16mb'. */
        maxBuffer?: Size;
        /** Milliseconds between checks whether the client is still there; 0 turns them off. Defaults to 30000. */
        heartbeat?: number;
    }

    export interface SocketSchema { params?: Rules; query?: Rules }
    export type SocketHandler<Params = any, Valid = AnyValid> = (socket: Socket, req: Request<Params, Valid>) => unknown;

    // ------------------------------------------------------------ Traces, metrics and logs

    export interface Log {
        debug(message: string | Error, fields?: LogFields): void;
        info(message: string | Error, fields?: LogFields): void;
        warn(message: string | Error, fields?: LogFields): void;
        error(message: string | Error, fields?: LogFields): void;
    }
    /** Details of a log line, or an error. */
    export type LogFields = object | Error;

    export type SpanValue = string | number | boolean | Array<string | number | boolean> | null | undefined;
    /** A timed step of a trace. */
    export interface Span {
        readonly traceId: string;
        readonly spanId: string;
        /** Header for a request to another service. fetch() sends it by itself. */
        readonly traceparent: string;
        set(name: string, value: SpanValue): this;
        set(attributes: Record<string, SpanValue>): this;
        /** Marks the step as failed, for errors that you handle yourself. */
        fail(err: unknown): this;
    }
    export interface Trace {
        /** Runs a function as a step of the trace and returns its result. */
        <T>(name: string, fn: (span: Span) => T): T;
        <T>(name: string, attributes: Record<string, SpanValue>, fn: (span: Span) => T): T;
    }

    export type Labels = Record<string, string | number | boolean | null | undefined>;
    /** Only goes up. */
    export interface Counter { add(value?: number, labels?: Labels): void }
    /** Goes up and down. */
    export interface Gauge { add(value?: number, labels?: Labels): void; set(value: number, labels?: Labels): void }
    /** Shows how values are distributed. */
    export interface Histogram { record(value: number, labels?: Labels): void }
    export interface Metrics {
        /** Creates a metric, or returns the one that has this name already. */
        counter(name: string, options?: { help?: string }): Counter;
        gauge(name: string, options?: { help?: string }): Gauge;
        /** The default buckets suit durations in seconds. */
        histogram(name: string, options?: { help?: string; buckets?: number[] }): Histogram;
        /** Runs whenever the metrics are read, e.g. to set a gauge. */
        onCollect(callback: () => unknown): this;
        /** All metrics in the text format of Prometheus. */
        text(): Promise<string>;
    }

    export interface ObserveOptions {
        /** Name of this application. Defaults to OTEL_SERVICE_NAME. */
        service?: string;
        /** `false` turns off traces, also when the environment has an endpoint. */
        traces?: boolean | {
            /** An OpenTelemetry collector, e.g. 'http://localhost:4318'. Defaults to OTEL_EXPORTER_OTLP_ENDPOINT. */
            endpoint?: string;
            headers?: Record<string, string>;
            /** Part of the traces to send, from 0 to 1. Defaults to 1. */
            sampleRate?: number;
            /** Continue the trace of the caller. Defaults to true. */
            trustHeader?: boolean;
        };
        /** Serves the metrics for Prometheus, at /metrics by default. */
        metrics?: boolean | { path?: string; guard?: Handler | Handler[] };
        logs?: boolean | {
            /** Defaults to 'info'. */
            level?: 'debug' | 'info' | 'warn' | 'error' | 'silent';
            /** Defaults to 'text' in a terminal and 'json' elsewhere. */
            format?: 'json' | 'text';
            stream?: { write(line: string): unknown; isTTY?: boolean };
            /** Log a line for every request. Defaults to true. */
            requests?: boolean;
        };
        /** Requests to leave out of traces and the log, e.g. health checks. */
        skip?: (req: Request) => boolean;
    }

    // ------------------------------------------------------------ Background jobs

    export interface JobOptions {
        /** How often a job may run until it works. Defaults to 3. */
        attempts?: number;
        /** Wait before the second attempt, doubled for each one after it: seconds, or a text such as '10s'. Or a function that returns the seconds. */
        backoff?: number | string | ((attempt: number, err: any) => Awaitable<number>);
        /** Jobs of this kind that one process runs at the same time. Defaults to 5. */
        concurrency?: number;
        /** Milliseconds until an attempt counts as failed. No limit by default. */
        timeout?: number;
        /** Runs the job by itself: a cron expression such as '0 8 * * mon-fri', or a duration such as '15m'. */
        schedule?: string;
        /** For the schedule, such as 'Asia/Bangkok'. Defaults to that of the server. */
        timezone?: string;
        /** Run once at the start if runs were missed while no server was up. Defaults to true. */
        catchUp?: boolean;
    }
    export interface Job<Data = any> {
        readonly id: string;
        readonly name: string;
        readonly data: Data;
        /** 1 for the first try. */
        readonly attempt: number;
        readonly attempts: number;
        readonly createdAt: Date;
        /** The time of the schedule that this run is for. */
        readonly scheduledFor?: Date;
        /** Aborted at the time limit, or when the process stops. Pass it on to fetch() and other slow work. */
        readonly signal: AbortSignal;
    }
    export interface FailedJob<Data = any> {
        id: string;
        data: Data;
        attempt: number;
        createdAt: Date;
        failedAt: Date;
        error: Error;
    }
    export interface JobType<Data = any> {
        readonly name: string;
        /** Adds a job. `added` is false when one with this id is waiting or running already. */
        add(...args: undefined extends Data ? [data?: Data, options?: AddJobOptions] : [data: Data, options?: AddJobOptions]): Promise<{ id: string; added: boolean }>;
        /** Jobs that used up their attempts, latest first. */
        failed(options?: { limit?: number }): Promise<Array<FailedJob<Data>>>;
        /** Runs a failed job again. */
        retry(id: string | number): Promise<boolean>;
        /** Deletes a waiting or failed job. */
        remove(id: string | number): Promise<boolean>;
        counts(): Promise<{ waiting: number; delayed: number; running: number; failed: number }>;
    }
    export interface AddJobOptions {
        /** Seconds, or a text such as '10m'. */
        delay?: number | string;
        at?: Date;
        /** While a job with this id is waiting or running, no other one is added. */
        id?: string | number;
    }
    export interface Jobs {
        define<Data = any>(name: string, handler: (data: Data, job: Job<Data>) => unknown): JobType<Data>;
        define<Data = any>(name: string, options: JobOptions, handler: (data: Data, job: Job<Data>) => unknown): JobType<Data>;
        /** Runs jobs in this process, for a worker without an application. */
        start(): Promise<void>;
        /** Waits for running jobs. After the timeout (10000 ms) they go back into the queue. */
        stop(options?: { timeout?: number }): Promise<void>;
        /** For app.register(jobs). */
        register(app: Application): void;
    }
    /** memoryJobs() or redisJobs(). */
    export interface JobStore { claim(...args: any[]): any }

    /** Work in the background: now, later or on a schedule. */
    export function jobs(options?: {
        /** Defaults to memoryJobs(). */
        store?: JobStore;
        /** Called instead of printing errors. Without `job` the store has a problem, without `next` the job will not run again. */
        onError?: (err: any, job?: Omit<Job, 'signal'>, next?: { retryIn: number }) => unknown;
    }): Jobs;
    /** Jobs in the memory of this process. They are lost when it stops. */
    export function memoryJobs(): JobStore;
    /** Jobs in Redis, for several processes. Takes a connected client of the `redis` or `ioredis` package and opens a second connection. */
    export function redisJobs(client: { eval(...args: any[]): any; publish(...args: any[]): any; duplicate(...args: any[]): any }, options?: {
        /** Applications that share a Redis server need different ones. Defaults to 'jobs:'. */
        prefix?: string;
        /** Milliseconds to wait for Redis. Defaults to 5000. */
        timeout?: number;
    }): JobStore;

    // ------------------------------------------------------------ Plugins

    export type PluginFunction<Options = any> = (app: Application, options: Options) => void | Application;
    export interface PluginObject<Options = any> {
        name?: string;
        /** Names of plugins that must be registered first. */
        requires?: string | string[];
        register: PluginFunction<Options>;
    }
    export type Plugin<Options = any> = PluginFunction<Options> | PluginObject<Options>;

    // ------------------------------------------------------------ Router and application

    export interface AddRoute<This> {
        <Path extends string | RegExp>(path: Path, ...handlers: Handlers<PathParams<Path>>): This;
        <Path extends string | RegExp, const Schema extends RouteSchema = RouteSchema>(path: Path, options: RouteOptions<Schema>, ...handlers: Handlers<PathParams<Path>, InferSchema<Schema>>): This;
    }
    export type RouteChain = { [Method in 'get' | 'post' | 'put' | 'delete' | 'patch' | 'head' | 'options' | 'all']: {
        (...handlers: Handlers): RouteChain;
        <const Schema extends RouteSchema = RouteSchema>(options: RouteOptions<Schema>, ...handlers: Handlers<any, InferSchema<Schema>>): RouteChain;
    } };

    export interface Router {
        get: AddRoute<this>;
        post: AddRoute<this>;
        put: AddRoute<this>;
        delete: AddRoute<this>;
        patch: AddRoute<this>;
        head: AddRoute<this>;
        options: AddRoute<this>;
        all: AddRoute<this>;
        /** WebSocket route. Middleware runs first and can refuse the connection. */
        ws<Path extends string | RegExp>(path: Path, handler: SocketHandler<PathParams<Path>>): this;
        ws<Path extends string | RegExp, const Schema extends SocketSchema = SocketSchema>(path: Path, options: SocketOptions<Schema>, handler: SocketHandler<PathParams<Path>, InferSchema<Schema>>): this;
        ws<Path extends string | RegExp>(path: Path, ...args: [...middleware: Handler[], handler: SocketHandler<PathParams<Path>>]): this;
        ws<Path extends string | RegExp, const Schema extends SocketSchema = SocketSchema>(path: Path, options: SocketOptions<Schema>, ...args: [...middleware: Handler[], handler: SocketHandler<PathParams<Path>, InferSchema<Schema>>]): this;
        use(...handlers: Array<Handler | Router | Handler[]>): this;
        use(path: string | RegExp, ...handlers: Array<Handler | Router | Handler[]>): this;
        /** Functions with four parameters handle errors. */
        use(...handlers: ErrorHandler[]): this;
        use(path: string | RegExp, ...handlers: ErrorHandler[]): this;
        route(path: string): RouteChain;
        group(prefix: string, define: (router: Router) => void): this;
        group(prefix: string, ...args: [...middleware: Handler[], define: (router: Router) => void]): this;
    }

    export interface ApplicationOptions {
        /** Trust X-Forwarded-* headers: true, or the number of proxies in front of the server. */
        trustProxy?: boolean | number;
        cookieSecret?: string | null;
        /** Send ETag headers and answer 304 for unchanged responses. */
        etag?: boolean;
        /** Language of validation messages: 'en', 'th' or one added with setLocale(). */
        locale?: string;
        /** Milliseconds until a request without an answer gets status 503. No limit by default. */
        timeout?: number;
        logErrors?: boolean;
        /** HTML error page in browsers. Defaults to true when NODE_ENV=development. */
        devErrors?: boolean;
    }

    export interface DocsOptions {
        path?: string;
        specPath?: string;
        ui?: 'rapidfy' | 'swagger';
        info?: { title?: string; version?: string; description?: string; [key: string]: unknown };
        servers?: Array<{ url: string; description?: string }>;
        securitySchemes?: Record<string, object>;
        security?: Array<Record<string, string[]>>;
        /** Any other part of an OpenAPI 3 document. */
        definition?: object;
        /** Files with @openapi comments, or YAML documents. */
        apis?: string[];
        /** Middleware that protects the documentation. */
        guard?: Handler | Handler[];
    }

    export interface Application extends Router {
        server: Server | null;
        locals: Record<string, any>;
        readonly settings: Required<ApplicationOptions>;
        readonly handleRequest: (req: IncomingMessage, res: ServerResponse) => void;
        /** For a server of your own: server.on('upgrade', app.handleUpgrade). */
        readonly handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
        /** Open WebSocket connections. */
        readonly sockets: Sockets;
        listen(port?: number | string, callback?: () => void): Server;
        listen(port: number | string, host: string, callback?: () => void): Server;
        listen(options: ListenOptions, callback?: () => void): Server;
        close(options?: { timeout?: number }): Promise<void>;
        enableGracefulShutdown(options?: { signals?: NodeJS.Signals[]; timeout?: number }): this;
        /** Runs before the application accepts requests; listen() waits for it. */
        onStart(hook: () => unknown): this;
        /** Runs the onStart hooks once, for when you do not call listen(). */
        ready(): Promise<void>;
        onClose(hook: () => unknown): this;
        register(plugin: PluginFunction<undefined | {}> | PluginObject<undefined | {}>): this;
        register<Options>(plugin: Plugin<Options>, options: Options): this;
        hasPlugin(name: string): boolean;
        /** Adds methods and getters. Declare them in TypeScript by extending the interfaces of this package. */
        extend(additions: {
            app?: Record<string, any> & ThisType<Application>;
            request?: Record<string, any> & ThisType<Request>;
            response?: Record<string, any> & ThisType<Response>;
        }): this;
        onError(handler: (err: any, req: Request, res: Response) => unknown): this;
        onNotFound(handler: Handler): this;
        docs(options?: DocsOptions): this;
        /** Turns on traces, metrics and logs. */
        observe(options?: ObserveOptions): this;
        /** Knows the running request by itself. Needs observe(). */
        readonly log: Log;
        /** Times a step of the running request, or of work outside of requests. Needs observe(). */
        readonly trace: Trace;
        /** Your own metrics. Needs observe(). */
        readonly metrics: Metrics;
        /** Writes a typed client for web pages when the application starts, e.g. to 'public/api.js'. Not when NODE_ENV=production. */
        client(file: string): this;
        routes(): Array<{ method: string; path: string | RegExp; options: RouteOptions }>;
    }

    export function Router(options?: { prefix?: string; tags?: string[] }): Router;

    export class HttpError extends Error {
        constructor(status: number, message?: string, options?: { details?: unknown; headers?: Record<string, string>; expose?: boolean; cause?: unknown });
        status: number;
        expose: boolean;
        details?: unknown;
        headers?: Record<string, string>;
    }

    // ------------------------------------------------------------ Middleware

    /** Bytes, or a text such as '500kb' or '1mb'. */
    export type Size = number | string;
    export interface BodyOptions { limit?: Size; rawBody?: boolean; type?: RegExp }

    export function json(options?: BodyOptions): Handler;
    export function urlencoded(options?: BodyOptions): Handler;
    export function xml(options?: BodyOptions): Handler;
    export function text(options?: BodyOptions): Handler;
    export function raw(options?: BodyOptions): Handler;
    export function formData(options?: {
        uploadDir?: string;
        storage?: 'disk' | 'memory';
        maxFileSize?: Size;
        maxFiles?: number;
        allowedTypes?: string[];
        filename?: (info: { filename: string; encoding: string; mimeType: string }) => string;
        autoCleanup?: boolean;
        fieldNameSize?: number;
        fieldSize?: Size;
        fields?: number;
        parts?: number;
        highWaterMark?: number;
        fileHwm?: number;
        preservePath?: boolean;
    }): Handler;
    export function cors(options?: {
        origin?: true | string | RegExp | Array<string | RegExp> | ((origin: string, req: Request) => Awaitable<boolean>);
        methods?: string | string[];
        allowedHeaders?: string | string[];
        exposedHeaders?: string | string[];
        credentials?: boolean;
        maxAge?: number;
        preflightContinue?: boolean;
        optionsSuccessStatus?: number;
    }): Handler;
    export function logger(options?: {
        format?: 'dev' | 'short' | 'tiny' | 'combined' | 'json' | ((log: Record<string, any>) => string);
        stream?: { write(line: string): unknown };
        skip?: (req: Request, res: Response) => boolean;
    }): Handler;
    export function requestId(options?: { header?: string; trustHeader?: boolean }): Handler;
    export function secureHeaders(overrides?: Record<string, string | false>): Handler;
    export function compress(options?: { threshold?: Size }): Handler;

    export interface RateLimitStore {
        increment(key: string, windowMs: number): Awaitable<{ count: number; resetAt: number }>;
    }
    export function rateLimit(options?: {
        windowMs?: number;
        max?: number;
        /** Who to count. Default: the IP address, or for IPv6 its /64 network. */
        key?: (req: Request) => string;
        skip?: (req: Request) => boolean;
        message?: string;
        store?: RateLimitStore;
        /** Answer without a limit while the store fails, instead of with status 503. */
        passOnStoreError?: boolean;
    }): Handler;
    /** Counts in Redis, for several processes. Takes a connected client of the `redis` or `ioredis` package. */
    export function redisStore(client: { eval(...args: any[]): any }, options?: {
        /** Start of the keys. Every limit needs its own. */
        prefix?: string;
        /** Milliseconds to wait for Redis. */
        timeout?: number;
    }): RateLimitStore;

    /** An answer that idempotency() keeps. Can be stored as JSON. */
    export interface KeptAnswer {
        status?: number;
        headers?: Array<[string, number | string | string[]]>;
        /** Base64, or null if the answer cannot be repeated. */
        body: string | null;
    }
    export interface IdempotencyStore {
        /** Must be atomic: takes the id for `lockMs` and returns nothing, or returns what is already there. */
        start(id: string, entry: { token: string; fingerprint: string }, lockMs: number): Awaitable<{ fingerprint: string; answer?: KeptAnswer | null } | null | undefined>;
        /** Extends the lock if it still has this token. */
        renew(id: string, token: string, lockMs: number): Awaitable<unknown>;
        /** Replaces the lock with the answer, unless it has another token. */
        save(id: string, entry: { token: string; fingerprint: string; answer: KeptAnswer }, keepMs: number): Awaitable<unknown>;
        /** Removes the lock if it still has this token. */
        release(id: string, token: string): Awaitable<unknown>;
    }
    /** Runs a request once, and answers repeated ones with the same Idempotency-Key header with the first answer. */
    export function idempotency(options?: {
        /** Defaults to memoryIdempotency(). */
        store?: IdempotencyStore;
        /** How long answers are kept: seconds, or a text such as '12h'. Defaults to '24h'. */
        expiresIn?: number | string;
        /** Refuse requests without a key. Defaults to true. */
        required?: boolean;
        /** Whose key it is. Defaults to req.user.sub or req.user.id, or else the Authorization header. */
        user?: (req: Request) => Awaitable<string | number | null | undefined>;
        /** Which answers are final. After the others the request can run again. Defaults to all except 4xx. */
        keepAnswer?: (status: number, req: Request) => Awaitable<boolean>;
    }): Handler;
    /** Answers in the memory of this process. */
    export function memoryIdempotency(): IdempotencyStore;
    /** Answers in Redis, for several processes. Takes a connected client of the `redis` or `ioredis` package. */
    export function redisIdempotency(client: { eval(...args: any[]): any }, options?: { prefix?: string; timeout?: number }): IdempotencyStore;

    // ------------------------------------------------------------ Cache

    /** Keeps answers and the versions of groups. Values can be stored as JSON. */
    export interface CacheStore {
        get(key: string): Awaitable<any>;
        set(key: string, value: any, keepMs: number): Awaitable<unknown>;
        /** The current version of each group, in the same order. A group without one gets a random one and keeps it for at least `keepMs`. */
        versions(groups: string[], keepMs: number): Awaitable<string[]>;
        /** Forgets the versions, so that the answers from before are no longer used. */
        clear(groups: string[]): Awaitable<unknown>;
    }
    export type CacheGroup = string | number;
    export interface CacheRouteOptions {
        /** Seconds, or a text such as '5m'. */
        expiresIn?: number | string;
        /** Names for clear(). */
        groups?: CacheGroup | CacheGroup[] | ((req: Request) => Awaitable<CacheGroup | CacheGroup[] | null | undefined>);
        /**
         * `false`: the answer is the same for everyone. `true`: every user has their own, by req.user.sub or req.user.id.
         * A function returns whose answer it is. By default, requests with a login or cookies do not use the cache.
         */
        user?: boolean | ((req: Request) => Awaitable<string | number | null | undefined>);
        /** What else the answer depends on, besides the address, e.g. the language. */
        key?: (req: Request) => unknown;
    }
    export interface Cache {
        /** Middleware that answers GET and HEAD requests from the cache. Put it after the login. */
        route(options?: CacheRouteOptions): Handler;
        /** Clears the answers of one or more groups. Fails if the store does. */
        clear(...groups: Array<CacheGroup | CacheGroup[]>): Promise<void>;
        clearAll(): Promise<void>;
    }
    export function cache(options?: {
        /** Defaults to memoryCache(). */
        store?: CacheStore;
        /** For routes that do not set their own. Defaults to one minute. */
        expiresIn?: number | string;
        /** Larger answers are not kept. Defaults to '1mb'. */
        maxSize?: Size;
    }): Cache;
    /** Answers in the memory of this process, 50 MB by default. */
    export function memoryCache(options?: { maxSize?: Size }): CacheStore;
    /** Answers in Redis, for several processes. Takes a connected client of the `redis` or `ioredis` package. */
    export function redisCache(client: { eval(...args: any[]): any }, options?: { prefix?: string; timeout?: number }): CacheStore;

    export function serveStatic(root: string, options?: {
        index?: string | false;
        maxAge?: number;
        immutable?: boolean;
        dotfiles?: 'ignore' | 'allow';
        spa?: boolean;
        headers?: Record<string, string>;
    }): Handler;
    export { serveStatic as static };

    // ------------------------------------------------------------ Login

    export interface Claims {
        sub?: string | number;
        iss?: string;
        aud?: string | string[];
        exp?: number;
        nbf?: number;
        iat?: number;
        [name: string]: any;
    }
    export interface AuthOptions<User = any> {
        /** At least 32 bytes. In a list the first one signs and all of them verify. */
        secret: string | Buffer | Array<string | Buffer>;
        /** Seconds, or a text such as '15m' or '7d'. Defaults to one hour. */
        expiresIn?: number | string;
        issuer?: string;
        audience?: string;
        /** Defaults to the "Authorization: Bearer" header. */
        getToken?: (req: Request) => string | null | undefined;
        /** Turns the claims into req.user. Return nothing to refuse the token. */
        loadUser?: (claims: Claims, req: Request) => Awaitable<User | null | undefined>;
        /** Defaults to user.roles or user.role. */
        getRoles?: (user: User) => string | string[] | null | undefined;
        /** Turns on login(), refresh(), logout() and logoutAll(). `true` keeps the sessions in memory. */
        sessions?: boolean | SessionOptions;
    }
    export interface SessionOptions {
        /** Defaults to memorySessions(). */
        store?: SessionStore;
        /** How long a login lasts without a refresh. Defaults to '30d'. */
        expiresIn?: number | string;
        /** Seconds in which the previous refresh token still works, for requests at the same time. Defaults to 10. */
        reuseWindow?: number;
        /** Look the session up on every request, so that a logout works at once. Defaults to true. */
        instantLogout?: boolean;
    }
    export interface Session {
        user: string;
        claims: Claims;
        /** Raised by every refresh. */
        count: number;
        /** Milliseconds, like Date.now(). */
        refreshedAt: number;
        expiresAt: number;
    }
    export interface SessionStore {
        create(id: string, session: Session): Awaitable<void>;
        get(id: string): Awaitable<Session | null | undefined>;
        /** Must be atomic: replaces the session only if its count is still `count`, and tells whether it did. */
        replace(id: string, count: number, session: Session): Awaitable<boolean>;
        delete(id: string): Awaitable<void>;
        /** Deletes all sessions of a user. */
        deleteUser(user: string): Awaitable<void>;
        /** With subscribe(), tells other servers at once which WebSockets to close. Without it they notice within a minute. */
        publish?: SocketBroker['publish'];
        subscribe?: SocketBroker['subscribe'];
    }
    export interface Tokens {
        /** The access token. */
        token: string;
        /** Works once: every refresh gives a new one. */
        refreshToken: string;
        /** Seconds until the access token expires. */
        expiresIn: number;
        /** Seconds until the login ends without a refresh. */
        refreshExpiresIn: number;
    }
    export interface Auth {
        sign(claims: Claims, options?: { expiresIn?: number | string }): string;
        /** Throws an HttpError with status 401 when the token is not valid. */
        verify(token: string): Claims;
        readonly requireLogin: Handler;
        readonly optionalLogin: Handler;
        /** Allows users who have at least one of the roles. */
        requireRole(...roles: Array<string | string[]>): Handler;
        /** Closes a WebSocket when the token it was opened with expires; code 4001 by default. */
        closeOnExpiry(socket: Socket, code?: number, reason?: string): void;
        /** Starts a session. `sub` is the id of the user. */
        login(claims: Claims & { sub: string | number }): Promise<Tokens>;
        /** Exchanges a refresh token, or throws an HttpError with status 401. `renewClaims` can update the claims, or end the session by returning nothing. */
        refresh(refreshToken: string | null | undefined, renewClaims?: (claims: Claims & { sub: string | number }) => Awaitable<Claims | null | undefined>): Promise<Tokens>;
        /** Ends the session of a refresh token and closes its WebSockets with code 4002. A wrong token is ignored. */
        logout(refreshToken: string | null | undefined): Promise<void>;
        /** Ends all sessions of a user and closes their WebSockets. */
        logoutAll(userId: string | number): Promise<void>;
    }
    /** Sessions in the memory of this process. */
    export function memorySessions(): SessionStore & { readonly size: number };
    /** Sessions in Redis, with a client of the redis or ioredis package. */
    export function redisSessions(client: { eval(...args: any[]): any; publish(...args: any[]): any; duplicate(...args: any[]): any }, options?: { prefix?: string; timeout?: number }): SessionStore;
    export function auth<User = any>(options: AuthOptions<User>): Auth;

    // ------------------------------------------------------------ Files

    /** What a browser should do with a file. */
    export interface FileView {
        /** By default from the ending of the key. */
        type?: string;
        /** The name for the download. */
        filename?: string;
        /** Show images, PDF, audio, video and plain text in the browser. Everything else, such as HTML, stays a download. */
        inline?: boolean;
    }
    export interface FileStorage {
        /** Takes a file of formData(), or bytes. Replaces a file with the same key. */
        save(file: UploadedFile | Uint8Array, options?: {
            /** By default a random name with the ending of the file. Can contain folders, such as 'reports/2027.pdf'. */
            key?: string;
            type?: string;
            filename?: string;
        }): Promise<{ key: string; size: number; type: string }>;
        /** Answers a request with the file, or the part of it that the client asks for. Throws an HttpError with status 404 if it is not there. */
        send(res: Response, key: string, options?: FileView): Promise<void>;
        read(key: string): Promise<import('stream').Readable>;
        /** Does nothing if the file is not there. */
        remove(key: string): Promise<void>;
        /** An address that opens the file without a login, for a while: '5m' by default, '7d' at most. Always null for diskFiles(). */
        link(key: string, options?: FileView & { expiresIn?: number | string }): Promise<string | null>;
    }
    /** Files in a folder of this computer. */
    export function diskFiles(folder: string): FileStorage;
    export interface S3Credentials {
        accessKeyId: string;
        secretAccessKey: string;
        sessionToken?: string;
    }
    /** Files in a bucket of Amazon S3, Cloudflare R2 or another service with the same API. */
    export function s3Files(options: {
        bucket: string;
        /** A function is called for every request, for keys that change. */
        credentials: S3Credentials | (() => Awaitable<S3Credentials>);
        /** Needed for Amazon S3. */
        region?: string;
        /** The address of another service, such as 'https://<account id>.r2.cloudflarestorage.com'. */
        endpoint?: string;
        /** Whether the bucket is in the path of the address, and not in the host name. Default: with an endpoint. */
        pathStyle?: boolean;
        /** Milliseconds without progress until a request is tried again; 30 seconds by default. */
        timeout?: number;
    }): FileStorage;

    /** Who logged in, from finish(). */
    export interface OAuthProfile<Data = any> {
        provider: string;
        /** Never changes at this provider. Store it to find the user again, and not the email. */
        id: string;
        email: string | null;
        /** Whether the provider has checked the email at some time. */
        emailVerified: boolean;
        /** Whether the provider hands out the address itself, such as Google for gmail.com, so that it belongs to this user today. */
        emailAuthoritative: boolean;
        name: string | null;
        picture: string | null;
        /** Everything that the provider said about the user. */
        raw: any;
        /** What start() was given. */
        data: Data;
    }
    export interface OAuthProvider {
        /** Letters, digits, - and _. Begins the state, and names the cookie. */
        name: string;
        /** The name in messages. */
        label?: string;
        authorizeUrl: string;
        tokenUrl: string;
        /** Separated by spaces. */
        scope?: string;
        getProfile(context: {
            /** What the tokenUrl answered. */
            tokens: any;
            /** Loads JSON from the provider with the access token. With `optional`, status 403 and 404 give null. */
            get(url: string, options?: { optional?: boolean }): Promise<any>;
            clientId: string;
        }): Awaitable<{ id: string | number; email?: string | null; emailVerified?: boolean; emailAuthoritative?: boolean; name?: string | null; picture?: string | null; raw?: any } | null>;
    }
    export interface OAuthLogin {
        readonly name: string;
        readonly label: string;
        /** Sends the browser to the provider. `data` is signed but readable, and finish() gives it back. */
        start(req: Request<any, any>, res: Response, options?: { data?: any }): Response;
        /** Checks what the browser brought back, and returns the user. Throws an HttpError: 400 to start again, or 502. */
        finish<Data = any>(req: Request<any, any>, res: Response, answer?: { code?: string; state?: string; error?: string }): Promise<OAuthProfile<Data>>;
    }
    /** Login with Google, GitHub or another provider with OAuth 2.0. */
    export function oauth(options: {
        provider: 'google' | 'github' | OAuthProvider;
        clientId: string;
        clientSecret: string;
        /** Where the provider sends people back to. Enter the same address there. */
        callbackUrl: string;
        /** Signs a cookie. At least 32 bytes; can be the secret of auth(). */
        secret: string | Buffer | Array<string | Buffer>;
        /** More parameters for the page of the provider, such as { prompt: 'select_account' }. */
        params?: Record<string, string>;
    }): OAuthLogin;
    /** A key for an authenticator app. */
    export interface TwoFactorKey {
        /** For people who type it instead of scanning the code. Show it once, and do not store it. */
        key: string;
        /** Store this one. */
        encryptedKey: string;
        /** The address in the QR code. On a phone, a link to it opens the app. */
        uri: string;
        /** A data URL for the `src` of an image. */
        qrCode: string;
    }
    export interface TwoFactor {
        /** `account` is what the app shows next to the issuer, such as the email address. */
        create(account: string): TwoFactorKey;
        /** Returns the step of the code, or null if it is wrong. Accept a step only if it is higher than the last one of this user, so that a code works once. */
        verify(code: string, encryptedKey: string): number | null;
        /** A token that says that the password was right. It opens no route. The user can read the data, but not change it. */
        createChallenge(data: any): string;
        /** Returns the data, or throws an HttpError with status 401. */
        readChallenge<Data = any>(challenge: string | null | undefined): Data;
        /** 10 codes by default. Show the codes once, and store the hashes. */
        createRecoveryCodes(count?: number): { codes: string[]; hashes: string[] };
        /** The hash to look for. Delete it in the same query, so that a code works once. */
        hashRecoveryCode(code: string): string;
    }
    /** The second step of a login: codes from an authenticator app, and recovery codes. */
    export function twoFactor(options: {
        /** The name of your application, which the app shows. */
        issuer: string;
        /** Encrypts the keys. At least 32 bytes. In a list, the first one encrypts and all of them decrypt. Users whose secret is lost cannot log in. */
        secret: string | Buffer | Array<string | Buffer>;
        /** Time to enter the code after the password; '5m' by default. */
        challengeExpiresIn?: number | string;
    }): TwoFactor;
    export interface ApiKeys {
        /** Show the key once. Store the hash, and the start to recognize the key in a list. */
        create(): { key: string; hash: string; start: string };
        /** The hash to store and to look for. */
        hash(key: string): string;
        /** Answers 401 without a key. Sets req.apiKey. */
        readonly requireKey: Handler;
        /** Also answers 403 unless the key has the scope. `or` is for requests without a key, such as auth.requireLogin. */
        requireScope(scope: string | ((req: Request) => string), options?: { or?: Handler }): Handler;
    }
    /** Lets other systems call the application with a key in a header. */
    export function apiKeys(options: {
        /** Looks for the hash in your database. The result becomes req.apiKey; without one, the key is refused. */
        find(hash: string, req: Request): Awaitable<{ scopes?: readonly string[]; expiresAt?: Date | string | number | null; [key: string]: any } | null | undefined>;
        /** Begins every key; 'key' by default. */
        prefix?: string;
        /** 'X-API-Key' by default. */
        header?: string;
    }): ApiKeys;
    export function hashPassword(password: string): Promise<string>;
    /** Pass undefined as the hash when the user does not exist; the answer is false. */
    export function verifyPassword(password: string, hash: string | null | undefined): Promise<boolean>;

    // ------------------------------------------------------------ Webhooks

    /** How a service signs its webhooks, with HMAC SHA-256. */
    export interface WebhookProvider {
        encoding: 'hex' | 'base64';
        read(req: Request): {
            id?: string | null;
            /** In seconds. */
            timestamp?: string;
            /** What is signed in front of the body. */
            prefix?: string;
            signatures: string[];
        } | null;
        /** Turns the secret into the key. By default, the text itself is the key. */
        toKey?(secret: string): string | Buffer;
        /** The service sends no time, so old webhooks cannot be refused. */
        hasNoTimestamp?: boolean;
        /** The id is the field `id` of the body. */
        hasIdInBody?: boolean;
    }
    type WebhookSecret = string | readonly string[];
    /** Middleware that only lets webhooks through that the service has signed. Sets req.webhook. */
    export function receiveWebhook(options: {
        /** With a function, each shop can have its own. Without a result, the request is refused. */
        secret: WebhookSecret | ((req: Request) => Awaitable<WebhookSecret | null | undefined>);
        /** 'standard' by default: https://www.standardwebhooks.com */
        provider?: 'standard' | 'stripe' | 'omise' | 'github' | WebhookProvider;
        /** How old a webhook can be; '5m' by default. */
        tolerance?: number | string;
        limit?: Size;
    }): Handler;
    /** What send() throws if the webhook did not arrive. */
    export interface WebhookError extends Error {
        name: 'WebhookError';
        /** Missing if there was no answer. */
        answerStatus?: number;
        /** `false` if there is no point in trying again. Jobs understand it. */
        retry?: false;
    }
    export interface Webhooks {
        /** The secret for one receiver. It is always the same for the same name, so there is no need to store it. */
        secretOf(name: string): string;
        /** What is wrong with an address, or null. */
        checkUrl(url: string): string | null;
        /** Sends once. Throws a WebhookError unless the status is from 200 to 299. Use the same id when you try again. */
        send(webhook: { url: string; id: string; secret: WebhookSecret; body: unknown; signal?: AbortSignal }): Promise<{ status: number; duration: number }>;
    }
    /** Signs and sends webhooks. */
    export function webhooks(options?: {
        /** For secretOf(). At least 32 bytes. */
        secret?: string | Buffer;
        /** Milliseconds for one request; 10 seconds by default. */
        timeout?: number;
        /** Also send to private addresses and without HTTPS. Only for development. */
        allowLocal?: boolean;
    }): Webhooks;

    // ------------------------------------------------------------ Validation set-up

    export function addRule(name: string, check: (value: any, param: string | undefined, context: RuleContext) => boolean, message?: string): void;
    export function setLocale(locale: string, texts?: Record<string, string>): void;

    // ------------------------------------------------------------ Databases

    export type DatabaseType = 'mysql' | 'mariadb' | 'postgres' | 'postgresql' | 'pg' | 'mongodb' | 'mongo';

    export function connectDB(name: string, type: DatabaseType, config: any): Promise<void>;
    /** Closes one connection, or all of them without a name. */
    export function disconnectDB(name?: string): Promise<void>;
    export function query<Row = any>(sql: string, values?: any[], name?: string): Promise<Row[]>;
    export function pgQuery<Row = any>(text: string, values?: any[], name?: string): Promise<Row[]>;
    export function mongoDB(dbName?: string, name?: string): any;
    /** Commits when the callback finishes and rolls back when it throws. `client` is the connection of the driver. */
    export function transaction<T>(callback: (client: any, tx: Transaction) => Promise<T>, name?: string): Promise<T>;
    /** Queries inside of a transaction. */
    export interface Transaction {
        sql: Sql;
        /** Takes a table created with table() too, and keeps its options. */
        table<Row extends object = any>(table: Table<Row>): Table<Row>;
        table<Row extends object = any>(name: string, options?: TableOptions<Row>): Table<Row>;
    }

    /** The rows, and how many the query found or changed. */
    export type SqlResult<Row = any> = Row[] & { readonly count: number; readonly insertId?: number | string };
    /** Runs when it is awaited. Inside another query it is a part of that one. */
    export interface SqlQuery<Row = any> extends Promise<SqlResult<Row>> {}
    /** The quoted name of a table or column, from sql.name(). */
    export interface SqlName { readonly name: string }
    export interface Sql {
        /** Sends the values apart from the SQL, so they cannot change the query: sql`SELECT * FROM notes WHERE id = ${id}`. `IN (${list})` takes a list. */
        <Row = any>(strings: TemplateStringsArray, ...values: unknown[]): SqlQuery<Row>;
        /** For a table or column whose name is in a variable. */
        name(name: string): SqlName;
        /** Any SQL from a text. It is not protected, so never pass a text that comes from a client. */
        raw<Row = any>(text: string): SqlQuery<Row>;
        /** Puts parts or values together, with ', ' or your own text between them. */
        join(parts: readonly unknown[], separator?: string): SqlQuery;
    }
    /** For PostgreSQL, MySQL and MariaDB. */
    export const sql: Sql & {
        /** For another connection than 'default'. */
        on(connection: string): Sql;
    };

    export interface TableOptions<Row extends object = any> {
        /** The column that identifies a row. Defaults to 'id'. */
        key?: keyof Row & string;
        /** The columns to return, e.g. without the password. Defaults to all. */
        columns?: Array<keyof Row & string>;
        /** Use createdAt in JavaScript for created_at in the database. */
        camelCase?: boolean;
    }
    /** Columns with the value they must have: null finds empty ones, and a list any of its values. Or sql`...` for other comparisons. */
    export type Where<Row extends object = any> = WhereValues<Row> | SqlQuery | ReadonlyArray<WhereValues<Row> | SqlQuery | undefined>;
    export type WhereValues<Row extends object = any> = { [Column in keyof Row]?: Row[Column] | ReadonlyArray<Row[Column]> | SqlQuery | null };
    /** Fields that are undefined are left out. */
    export type RowValues<Row extends object = any> = { [Column in keyof Row]?: Row[Column] | SqlQuery | null };
    export type OrderBy<Row extends object = any> = { [Column in keyof Row]?: 'asc' | 'desc' };
    export interface Table<Row extends object = any> {
        find(options?: { where?: Where<Row>; columns?: Array<keyof Row & string>; orderBy?: OrderBy<Row>; limit?: number; offset?: number }): Promise<Row[]>;
        first(where: Where<Row>, options?: { columns?: Array<keyof Row & string>; orderBy?: OrderBy<Row> }): Promise<Row | undefined>;
        count(where?: Where<Row>): Promise<number>;
        /** One page of rows, and how many there are in all. Defaults to page 1 with 20 rows. */
        paginate(options?: { where?: Where<Row>; columns?: Array<keyof Row & string>; orderBy?: OrderBy<Row>; page?: number; limit?: number }): Promise<{ rows: Row[]; total: number; page: number; limit: number }>;
        /** Returns the new row. MySQL finds it by its AUTO_INCREMENT number, or by the key in `values`. */
        insert(values: RowValues<Row>): Promise<Row>;
        /** Adds all rows with one query, and returns how many. */
        insertMany(rows: ReadonlyArray<RowValues<Row>>): Promise<number>;
        /** Returns how many rows matched. */
        update(where: Where<Row>, values: RowValues<Row>): Promise<number>;
        /** Changes one row and returns it. */
        updateOne(where: Where<Row>, values: RowValues<Row>): Promise<Row | undefined>;
        /** Returns how many rows were deleted. */
        delete(where: Where<Row>): Promise<number>;
    }
    /** The common queries for a table in PostgreSQL, MySQL or MariaDB. */
    export function table<Row extends object = any>(name: string, options?: TableOptions<Row> & { /** Defaults to 'default'. */ connection?: string }): Table<Row>;
    export const db: {
        connect(name: string, type: DatabaseType, config: any): Promise<void>;
        disconnect(name: string): Promise<void>;
        disconnectAll(): Promise<void>;
        getConnection(name: string): any;
        health(): Promise<Record<string, boolean>>;
    };
}
