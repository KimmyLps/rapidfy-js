'use strict';

/** Numbers of the lines that are new in `after`. Without `before`, none: the whole file is new then. */
function changedLines(before, after) {
    if (before === undefined) return new Set();
    const [a, b] = [before.split('\n'), after.split('\n')];
    // Longest common subsequence: same[i][j] lines are the same from a[i] and b[j] to the end.
    const same = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) same[i][j] = a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
    }
    const changed = new Set();
    for (let i = 0, j = 0; j < b.length;) {
        if (i < a.length && a[i] === b[j]) { i++; j++; } else if (i < a.length && same[i + 1][j] >= same[i][j + 1]) i++;
        else changed.add(j++);
    }
    return changed;
}

module.exports = { changedLines };
