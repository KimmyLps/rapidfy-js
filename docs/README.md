# Guides

These pages are also a [website with search](https://kimmylps.github.io/rapidfy-js/).

New here? Begin with the [quick start](../README.md#quick-start), or build an application in the tutorial. These guides describe the newest version of RapidfyJS.

## Learn step by step

Build the departure board of a railway station, from one file to an application that is ready for the internet.

* [Your first route](tutorial/first-route.md): create a project, and read its documentation
* [Check what comes in](tutorial/check-requests.md): rules for the data that clients send
* [Keep data in a database](tutorial/database.md): PostgreSQL, without installing it
* [Let the staff log in](tutorial/login.md): passwords, tokens and protected routes
* [Update the board live](tutorial/live-board.md): a page that changes by itself
* [Work in the background](tutorial/background-work.md): emails that are tried again, and a daily schedule
* [Test it](tutorial/testing.md): real requests to the real application
* [Get ready for real passengers](tutorial/going-live.md): limits, headers and a clean stop

## Build an API

* [Project structure](project-structure.md): what `npx rapidfy-js new` creates, and how to extend it
* [Routing](routing.md): paths, parameters, routers and groups
* [Middleware](middleware.md): what is included, and rate limits across servers
* [Validation](validation.md): rules, your own messages, and TypeScript types
* [Requests and responses](requests-and-responses.md): cookies, files and live updates
* [File uploads](file-uploads.md): forms with files, and keeping them on a disk, Amazon S3 or Cloudflare R2
* [Content managed by admins](shared-pictures.md): products or articles that everyone sees, and every admin can change
* [Errors](errors.md)
* [Databases](databases.md): PostgreSQL, MySQL, MariaDB and MongoDB

## Connect to it

* [API documentation](api-documentation.md): the page at `/docs` and OpenAPI
* [Typed client](typed-client.md): call the API from a web page
* [Login and roles](login.md): tokens, refresh tokens, logout, Google and GitHub, two-step login
* [API keys](api-keys.md): let other systems call the API
* [Webhooks](webhooks.md): tell other systems what happened, and check what they send
* [Organizations, roles and owners](organizations.md): teams and companies that share files, keys and webhooks, and owners of your own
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
