'use strict';

const rapidfyJs = require('rapidfy-js');

/** Where uploaded files are: in a bucket, which several servers share, or else in a folder of this computer. */
const createStorage = (config) => (config.s3 ? rapidfyJs.s3Files(config.s3) : rapidfyJs.diskFiles(config.filesFolder));

module.exports = { createStorage };
