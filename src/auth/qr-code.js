'use strict';

/*
 * Draws a QR code (ISO/IEC 18004) for a text, as bytes and with error correction level M, which
 * survives a damage of 15 %. The address in the code of an authenticator app contains a secret, so it must
 * not go to a website that draws QR codes.
 */

// By version, from 1 to 40: error correction bytes in a block, and the number of blocks.
const ECC_LENGTH = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, ...new Array(19).fill(28)];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];
const LEVEL_M = 0;
const QUIET_ZONE = 4;

const MASKS = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** The bytes that fit into a version, with those for error correction. */
function capacityOf(version) {
    let modules = (16 * version + 128) * version + 64;
    if (version >= 2) {
        const alignments = Math.floor(version / 7) + 2;
        modules -= (25 * alignments - 10) * alignments - 55;
        if (version >= 7) modules -= 36;
    }
    return Math.floor(modules / 8);
}

const dataLengthOf = (version) => capacityOf(version) - ECC_LENGTH[version - 1] * BLOCKS[version - 1];

// ----------------------------------------------------
// Bytes
// ----------------------------------------------------

/** Product in the field GF(256) with the polynomial 0x11d. */
function multiply(a, b) {
    let product = 0;
    for (let bit = 7; bit >= 0; bit--) {
        product = (product << 1) ^ ((product >>> 7) * 0x11d);
        product ^= ((b >>> bit) & 1) * a;
    }
    return product;
}

/** The polynomial that the error correction divides by, without its first coefficient. */
function createDivisor(length) {
    const divisor = new Array(length).fill(0);
    divisor[length - 1] = 1;
    let root = 1;
    for (let i = 0; i < length; i++) {
        for (let j = 0; j < length; j++) divisor[j] = multiply(divisor[j], root) ^ (divisor[j + 1] || 0);
        root = multiply(root, 2);
    }
    return divisor;
}

/** The remainder of the division: the error correction (Reed-Solomon) of a block. */
function correctionOf(block, divisor) {
    const remainder = new Array(divisor.length).fill(0);
    for (const byte of block) {
        const factor = byte ^ remainder.shift();
        remainder.push(0);
        divisor.forEach((coefficient, i) => { remainder[i] ^= multiply(coefficient, factor); });
    }
    return remainder;
}

function encodeData(bytes, version) {
    const length = dataLengthOf(version);
    const bits = ['0100', bytes.length.toString(2).padStart(version < 10 ? 8 : 16, '0')]; // 0100: the text is in bytes.
    for (const byte of bytes) bits.push(byte.toString(2).padStart(8, '0'));
    const text = `${bits.join('')}0000`.slice(0, length * 8);
    const data = text.match(/.{1,8}/g).map((group) => parseInt(group.padEnd(8, '0'), 2));
    for (let pad = 0xec; data.length < length; pad ^= 0xec ^ 0x11) data.push(pad);
    return data;
}

/** Divides the data into blocks, adds the error correction, and mixes the blocks. */
function encodeBlocks(data, version) {
    const count = BLOCKS[version - 1];
    const shortLength = Math.floor(data.length / count);
    const shortBlocks = count - (data.length % count);
    const divisor = createDivisor(ECC_LENGTH[version - 1]);
    const blocks = [];
    for (let i = 0, start = 0; i < count; i++) {
        const end = start + shortLength + (i < shortBlocks ? 0 : 1);
        blocks.push(data.slice(start, end));
        start = end;
    }
    const corrections = blocks.map((block) => correctionOf(block, divisor));
    const mix = (lists) => Array.from({ length: lists.at(-1).length }, (_, i) => lists.filter((list) => i < list.length).map((list) => list[i])).flat();
    return [...mix(blocks), ...mix(corrections)];
}

// ----------------------------------------------------
// Modules, the small squares
// ----------------------------------------------------

/** Adds the remainder of a division by the generator to a number, for the format and the version. */
function withRemainder(value, generator, length) {
    let remainder = value << length;
    for (let bit = 31 - Math.clz32(remainder); bit >= length; bit--) {
        if ((remainder >>> bit) & 1) remainder ^= generator << (bit - length);
    }
    return (value << length) | remainder;
}

function alignmentPositions(version, size) {
    if (version === 1) return [];
    const count = Math.floor(version / 7) + 2;
    const distance = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
    const positions = Array.from({ length: count - 1 }, (_, i) => size - 7 - i * distance);
    return [6, ...positions.reverse()];
}

class Matrix {
    constructor(version) {
        this.version = version;
        this.size = version * 4 + 17;
        this.dark = Array.from({ length: this.size }, () => new Array(this.size).fill(false));
        this.reserved = Array.from({ length: this.size }, () => new Array(this.size).fill(false));
        this._drawPatterns();
    }

    /** Sets a module that belongs to a pattern and not to the data. */
    _reserve(x, y, dark) {
        if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
        this.dark[y][x] = dark;
        this.reserved[y][x] = true;
    }

    /** Squares inside of each other around a point; light where the distance is in the list. */
    _drawSquares(centerX, centerY, radius, light) {
        for (let dy = -radius; dy <= radius; dy++) {
            for (let dx = -radius; dx <= radius; dx++) this._reserve(centerX + dx, centerY + dy, !light.includes(Math.max(Math.abs(dx), Math.abs(dy))));
        }
    }

    _drawPatterns() {
        const { size, version } = this;
        for (let i = 0; i < size; i++) {
            this._reserve(6, i, i % 2 === 0);
            this._reserve(i, 6, i % 2 === 0);
        }
        for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]]) this._drawSquares(x, y, 4, [2, 4]);

        const positions = alignmentPositions(version, size);
        const last = positions.length - 1;
        positions.forEach((x, i) => positions.forEach((y, j) => {
            const isCorner = (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
            if (!isCorner) this._drawSquares(x, y, 2, [1]);
        }));

        this.drawFormat(0); // Reserves the place.
        if (version < 7) return;
        const bits = withRemainder(version, 0x1f25, 12);
        for (let i = 0; i < 18; i++) {
            const dark = ((bits >>> i) & 1) === 1;
            const [a, b] = [size - 11 + (i % 3), Math.floor(i / 3)];
            this._reserve(a, b, dark);
            this._reserve(b, a, dark);
        }
    }

    /** Level and mask, twice. */
    drawFormat(mask) {
        const { size } = this;
        const bits = withRemainder((LEVEL_M << 3) | mask, 0x537, 10) ^ 0x5412;
        const isDark = (i) => ((bits >>> i) & 1) === 1;
        for (let i = 0; i < 15; i++) {
            // Around the square at the top left, without the lines that join the squares.
            if (i < 8) this._reserve(8, i < 6 ? i : i + 1, isDark(i));
            else this._reserve(i === 8 ? 7 : 14 - i, 8, isDark(i));
            // Next to the other two.
            if (i < 8) this._reserve(size - 1 - i, 8, isDark(i));
            else this._reserve(8, size - 15 + i, isDark(i));
        }
        this._reserve(8, size - 8, true);
    }

    /** Fills columns of two modules from the right, up and down in turns. */
    drawData(bytes) {
        const { size } = this;
        let index = 0;
        for (let right = size - 1; right >= 1; right -= 2) {
            if (right === 6) right = 5;
            const isUpward = ((right + 1) & 2) === 0;
            for (let i = 0; i < size; i++) {
                const y = isUpward ? size - 1 - i : i;
                for (const x of [right, right - 1]) {
                    if (this.reserved[y][x] || index >= bytes.length * 8) continue;
                    this.dark[y][x] = ((bytes[index >>> 3] >>> (7 - (index & 7))) & 1) === 1;
                    index++;
                }
            }
        }
    }

    /** Changes the data with a mask. A second time takes it back. */
    applyMask(mask) {
        const invert = MASKS[mask];
        for (let y = 0; y < this.size; y++) {
            for (let x = 0; x < this.size; x++) if (!this.reserved[y][x] && invert(x, y)) this.dark[y][x] = !this.dark[y][x];
        }
    }

    /** How hard it is to read for a camera: long lines, large areas, false corners, and too much of one color. */
    penalty() {
        const { size, dark } = this;
        const rows = dark.map((row) => row.map(Number).join(''));
        const columns = dark.map((_, x) => dark.map((row) => Number(row[x])).join(''));
        let penalty = 0;
        for (const line of [...rows, ...columns]) {
            for (const [run] of line.matchAll(/0{5,}|1{5,}/g)) penalty += run.length - 2;
            penalty += [...line.matchAll(/(?=10111010000|00001011101)/g)].length * 40;
        }
        for (let y = 1; y < size; y++) {
            for (let x = 1; x < size; x++) {
                if (dark[y][x] === dark[y - 1][x] && dark[y][x] === dark[y][x - 1] && dark[y][x] === dark[y - 1][x - 1]) penalty += 3;
            }
        }
        const share = rows.join('').replaceAll('0', '').length / (size * size);
        return penalty + Math.floor(Math.abs(share * 100 - 50) / 5) * 10;
    }
}

function createMatrix(text) {
    const bytes = Buffer.from(text);
    let version = 1;
    // 4 bits for the kind of data, then the length.
    while (version <= 40 && Math.ceil((4 + (version < 10 ? 8 : 16)) / 8 + bytes.length) > dataLengthOf(version)) version++;
    if (version > 40) throw new RangeError('The text is too long for a QR code');

    const matrix = new Matrix(version);
    matrix.drawData(encodeBlocks(encodeData(bytes, version), version));
    let best = { penalty: Infinity };
    for (let mask = 0; mask < MASKS.length; mask++) {
        matrix.applyMask(mask);
        matrix.drawFormat(mask);
        const penalty = matrix.penalty();
        if (penalty < best.penalty) best = { mask, penalty };
        matrix.applyMask(mask);
    }
    matrix.applyMask(best.mask);
    matrix.drawFormat(best.mask);
    return matrix;
}

/** @returns {string} A data URL with an SVG image, black on white. Cameras need the light edge around it. */
function createQrCode(text) {
    const { size, dark } = createMatrix(text);
    const width = size + 2 * QUIET_ZONE;
    let path = '';
    dark.forEach((row, y) => row.forEach((isDark, x) => {
        if (isDark) path += `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`;
    }));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${width}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${width}v${width}H0z"/><path d="${path}"/></svg>`;
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

module.exports = { createMatrix, createQrCode };
