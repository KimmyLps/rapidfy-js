'use strict';

const { AsyncLocalStorage } = require('async_hooks');

// One storage for the whole process: the database manager and fetch() are shared by all applications,
// so they find the application to report to through the span that is active.
const storage = new AsyncLocalStorage();

module.exports = {
    /** The span that the running code belongs to, if any. */
    current: () => storage.getStore(),
    run: (span, fn) => storage.run(span, fn),
    exit: (fn) => storage.exit(fn),
    /** Whether any application is observed. Drivers that need a switch before they report anything look at it. */
    isObserving: false,
};
