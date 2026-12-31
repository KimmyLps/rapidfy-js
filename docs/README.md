# Guides

New here? Begin with the [quick start](../README.md#quick-start). These guides describe the newest version of RapidfyJS.

## Build an API

* [Project structure](project-structure.md): what `npx rapidfy-js new` creates, and how to extend it
* [Routing](routing.md): paths, parameters, routers and groups
* [Middleware](middleware.md): what is included, and rate limits across servers
* [Validation](validation.md): rules, your own messages, and TypeScript types
* [Requests and responses](requests-and-responses.md): cookies, files and live updates
* [File uploads](file-uploads.md)
* [Errors](errors.md)
* [Databases](databases.md): PostgreSQL, MySQL, MariaDB and MongoDB

## Connect to it

* [API documentation](api-documentation.md): the page at `/docs` and OpenAPI
* [Typed client](typed-client.md): call the API from a web page
* [Login and roles](login.md): tokens, refresh tokens and logout
* [WebSocket](websocket.md): rooms, and several servers

## Run it

* [Background jobs](background-jobs.md): retries, schedules and workers
* [Cache](cache.md): keep the answers of routes
* [Time limits and repeated requests](time-limits.md)
* [Traces, metrics and logs](observability.md)
* [Plugins](plugins.md): extend the application
* [Going to production](production.md): proxies, nginx and shutdown

## Before you choose it

* [What is inside](what-is-inside.md): what each part is built on, and the protections
* [Use with other libraries](other-libraries.md): Drizzle, Prisma, BullMQ, Socket.IO and zod
* [Speed](../benchmark/README.md): a comparison with Express that you can repeat

Upgrading from 1.x? The [changelog](../CHANGELOG.md#upgrading-from-1x) lists what to check.
