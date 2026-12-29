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

    export type Handler<Params = any> = (req: Request<Params>, res: Response, next: Next) => unknown;
    export type ErrorHandler = (err: any, req: Request, res: Response, next: Next) => unknown;
    export type Handlers<Params = any> = Array<Handler<Params> | Array<Handler<Params>>>;

    // ------------------------------------------------------------ Validation

    export interface RuleContext { data: any; field: string; req: Request }
    export type CustomRule = (value: any, context: RuleContext) => boolean | string;
    /** 'required|string|max:255', or an array when a rule itself contains "|". */
    export type Rule = string | RegExp | CustomRule | Array<string | RegExp | CustomRule>;
    export type Rules = Record<string, Rule>;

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

    export interface RouteOptions {
        /** Checked before the handlers run; the clean values are in req.valid. */
        schema?: { params?: Rules; query?: Rules; body?: Rules };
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

    export interface Request<Params = any> extends IncomingMessage {
        app: Application;
        params: Params;
        query: Record<string, any>;
        body: any;
        rawBody?: Buffer;
        files?: Record<string, UploadedFile | UploadedFile[] | any>;
        /** Data checked by the route's schema. */
        valid: { params?: any; query?: any; body?: any } & Record<'params' | 'query' | 'body', any>;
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
        /** Room for your own middleware, e.g. req.user. */
        [key: string]: any;

        get(name: string): string | undefined;
        accepts(type: string): boolean;
        bearerToken(): string | null;
        basicAuth(): { username: string; password: string } | null;
        validate<T = any>(sources: Source | Source[], rules: Rules, options?: ValidationOptions): ValidationResult<T>;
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

    export interface SocketOptions {
        /** Checked before the connection opens; the clean values are in req.valid. */
        schema?: { params?: Rules; query?: Rules };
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

    export type SocketHandler<Params = any> = (socket: Socket, req: Request<Params>) => unknown;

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
        <Path extends string | RegExp>(path: Path, options: RouteOptions, ...handlers: Handlers<PathParams<Path>>): This;
    }
    export type RouteChain = { [Method in 'get' | 'post' | 'put' | 'delete' | 'patch' | 'head' | 'options' | 'all']: {
        (...handlers: Handlers): RouteChain;
        (options: RouteOptions, ...handlers: Handlers): RouteChain;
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
        ws<Path extends string | RegExp>(path: Path, options: SocketOptions, handler: SocketHandler<PathParams<Path>>): this;
        ws<Path extends string | RegExp>(path: Path, ...args: [...middleware: Handler[], handler: SocketHandler<PathParams<Path>>]): this;
        ws<Path extends string | RegExp>(path: Path, options: SocketOptions, ...args: [...middleware: Handler[], handler: SocketHandler<PathParams<Path>>]): this;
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
    export function hashPassword(password: string): Promise<string>;
    /** Pass undefined as the hash when the user does not exist; the answer is false. */
    export function verifyPassword(password: string, hash: string | null | undefined): Promise<boolean>;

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
    export function transaction<T>(callback: (client: any) => Promise<T>, name?: string): Promise<T>;
    export const db: {
        connect(name: string, type: DatabaseType, config: any): Promise<void>;
        disconnect(name: string): Promise<void>;
        disconnectAll(): Promise<void>;
        getConnection(name: string): any;
        health(): Promise<Record<string, boolean>>;
    };
}
