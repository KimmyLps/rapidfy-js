'use strict';

const file = 'console.log("Hello");\n'.repeat(500).slice(0, 10 * 1024);

module.exports = {
    file,
    list: Array.from({ length: 500 }, (_, i) => ({
        id: i + 1, name: `Product number ${i + 1}`, price: i * 3.5, tags: ['a', 'b', 'c'], inStock: i % 2 === 0, description: 'x'.repeat(100),
    })),
    // A REST API with 300 routes: 60 resources, 5 routes each.
    resources: Array.from({ length: 60 }, (_, i) => `resource${i}`),
};
