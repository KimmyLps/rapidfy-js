'use strict';

const crypto = require('crypto');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/** Like encodeURIComponent(), and also the characters that it leaves out but the signature does not. */
const encode = (text) => encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** In the order of their bytes, and not of a language. */
const sortByName = (entries) => entries.sort(([a], [b]) => (a < b ? -1 : 1));

/**
 * AWS Signature Version 4, which all services like S3 understand.
 * https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
 */
function createSigner({ region, service = 's3' }) {
    /** @returns {{ credential: string, signature: string, signedHeaders: string, query: string }} */
    function sign({ method, path, query, headers, payloadHash, time, secretAccessKey, accessKeyId }) {
        const scope = `${time.slice(0, 8)}/${region}/${service}/aws4_request`;
        const credential = `${accessKeyId}/${scope}`;
        const lines = sortByName(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value).trim().replace(/\s+/g, ' ')]));
        const signedHeaders = lines.map(([name]) => name).join(';');
        const all = typeof query === 'function' ? query(credential, signedHeaders) : query;
        const queryText = sortByName(Object.entries(all).map(([name, value]) => [encode(name), encode(value)])).map((pair) => pair.join('=')).join('&');

        const request = [method, path, queryText, ...lines.map((line) => line.join(':')), '', signedHeaders, payloadHash].join('\n');
        const text = ['AWS4-HMAC-SHA256', time, scope, sha256(request)].join('\n');
        const key = [region, service, 'aws4_request'].reduce(hmac, hmac(`AWS4${secretAccessKey}`, time.slice(0, 8)));
        return { credential, signedHeaders, query: queryText, signature: hmac(key, text).toString('hex') };
    }

    const toTime = (date) => `${date.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;

    return {
        /** The headers of a request, with its signature. */
        signHeaders({ method, host, path, headers = {}, payloadHash, credentials, date = new Date() }) {
            const time = toTime(date);
            const signed = {
                ...headers,
                host,
                'x-amz-content-sha256': payloadHash,
                'x-amz-date': time,
                ...(credentials.sessionToken && { 'x-amz-security-token': credentials.sessionToken }),
            };
            const { credential, signedHeaders, signature } = sign({ method, path, query: {}, headers: signed, payloadHash, time, ...credentials });
            return { ...signed, authorization: `AWS4-HMAC-SHA256 Credential=${credential}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
        },

        /** The query of a link that works without headers, for `expiresIn` seconds. */
        signQuery({ method, host, path, query = {}, expiresIn, credentials, date = new Date() }) {
            const time = toTime(date);
            const result = sign({
                method,
                path,
                headers: { host },
                payloadHash: 'UNSIGNED-PAYLOAD',
                time,
                ...credentials,
                query: (credential, signedHeaders) => ({
                    ...query,
                    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
                    'X-Amz-Credential': credential,
                    'X-Amz-Date': time,
                    'X-Amz-Expires': expiresIn,
                    'X-Amz-SignedHeaders': signedHeaders,
                    ...(credentials.sessionToken && { 'X-Amz-Security-Token': credentials.sessionToken }),
                }),
            });
            return `${result.query}&X-Amz-Signature=${result.signature}`;
        },
    };
}

module.exports = { createSigner, encode, sha256 };
