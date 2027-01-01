'use strict';

const rapidfyJs = require('rapidfy-js');

/** Work that no request should wait for. With Redis, it survives a restart and any server can do it. */
const createJobs = (redis) => rapidfyJs.jobs(redis ? { store: rapidfyJs.redisJobs(redis) } : {});

module.exports = { createJobs };
