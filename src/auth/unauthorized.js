'use strict';

const HttpError = require('../core/HttpError');

function unauthorized(message, isInvalid) {
    return new HttpError(401, message, { headers: { 'WWW-Authenticate': isInvalid ? 'Bearer error="invalid_token"' : 'Bearer' } });
}

module.exports = unauthorized;
