'use strict';

/**
 * Writes the compressed Swagger UI files in src/docs/swagger-ui.
 *
 *   npm pack swagger-ui-dist@5.17.14 && tar xzf swagger-ui-dist-5.17.14.tgz
 *   node scripts/pack-swagger-ui.js package
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const source = process.argv[2];
if (!source) throw new Error('Pass the folder of an unpacked swagger-ui-dist package');
const target = path.join(__dirname, '../src/docs/swagger-ui');

const { BROTLI_PARAM_QUALITY, BROTLI_PARAM_LGWIN, BROTLI_PARAM_SIZE_HINT } = zlib.constants;

function pack(name, files) {
    const text = files.map((file) => fs.readFileSync(path.join(source, file), 'utf8').replace(/\n?\/[/*]# sourceMappingURL=.*\s*$/, '')).join('\n');
    const body = Buffer.from(text);
    // The window has to span both scripts, because they contain the same libraries.
    const packed = zlib.brotliCompressSync(body, { params: { [BROTLI_PARAM_QUALITY]: 11, [BROTLI_PARAM_LGWIN]: 24, [BROTLI_PARAM_SIZE_HINT]: body.length } });
    fs.writeFileSync(path.join(target, `${name}.br`), packed);
    console.log(`${name}: ${body.length} -> ${packed.length} bytes`);
}

pack('swagger-ui.js', ['swagger-ui-bundle.js', 'swagger-ui-standalone-preset.js']);
pack('swagger-ui.css', ['swagger-ui.css']);
