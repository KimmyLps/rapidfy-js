'use strict';

/** Turns an `origin` option into a check: text, RegExp, a list of them, `true` for every origin, or a function. */
function createOriginCheck(allowed) {
    if (allowed === true) return () => true; // Allows any origin; only when asked for explicitly.
    if (typeof allowed === 'function') return allowed;
    const list = [].concat(allowed);
    return (origin) => list.some((item) => (item instanceof RegExp ? item.test(origin) : item === origin));
}

module.exports = createOriginCheck;
