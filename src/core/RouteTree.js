'use strict';

const { toComparable } = require('./path-pattern');

const createNode = () => ({ children: new Map(), param: null, routes: [], wildcards: [] });

/**
 * Segment trie. Looking up a request costs time in proportion to the length of its path, not to
 * the number of routes. When several routes match, the one registered first wins.
 */
class RouteTree {
    constructor() {
        this.root = createNode();
        this.regexRoutes = [];
        this.size = 0;
    }

    /** @param {{ method: string, pattern: object }} route */
    add(route) {
        route.order = this.size++;
        if (route.pattern.regex) {
            this.regexRoutes.push(route);
            return;
        }
        let node = this.root;
        for (const segment of route.pattern.segments) {
            if (segment.type === 'wildcard') {
                node.wildcards.push(route);
                return;
            }
            if (segment.type === 'param') {
                node.param = node.param || createNode();
                node = node.param;
            } else {
                if (!node.children.has(segment.value)) node.children.set(segment.value, createNode());
                node = node.children.get(segment.value);
            }
        }
        node.routes.push(route);
    }

    /** All routes, of any method, whose path matches; in registration order. */
    lookup(segments) {
        const found = [];
        collect(this.root, segments, 0, found);
        if (this.regexRoutes.length > 0) {
            const path = toComparable(segments);
            for (const route of this.regexRoutes) {
                route.pattern.regex.lastIndex = 0;
                if (route.pattern.regex.test(path)) found.push(route);
            }
        }
        return found.length > 1 ? found.sort((a, b) => a.order - b.order) : found;
    }
}

function collect(node, segments, index, found) {
    if (node.wildcards.length > 0) found.push(...node.wildcards);
    if (index === segments.length) {
        if (node.routes.length > 0) found.push(...node.routes);
        return;
    }
    const child = node.children.get(segments[index]);
    if (child) collect(child, segments, index + 1, found);
    // An empty segment ("/users//posts") is not a parameter value.
    if (node.param && segments[index] !== '') collect(node.param, segments, index + 1, found);
}

module.exports = RouteTree;
