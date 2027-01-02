'use strict';

const dns = require('dns');
const net = require('net');

/*
 * Users choose where webhooks go. Without these checks, they could let the server call itself, its database, or
 * the address where cloud providers hand out keys (169.254.169.254), which nobody reaches from outside.
 */

// What IANA does not list as reachable from everywhere.
const closed = new net.BlockList();
for (const [address, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
    ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
    ['224.0.0.0', 4], ['240.0.0.0', 4],
]) closed.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) closed.addSubnet(address, prefix, 'ipv6');
// All public IPv6 addresses are in here. The others include ::1, private networks, and forms that contain an IPv4 address.
const open = new net.BlockList();
open.addSubnet('2000::', 3, 'ipv6');

function isPublic(address) {
    const family = net.isIP(address);
    if (family === 4) return !closed.check(address, 'ipv4');
    return family === 6 && open.check(address, 'ipv6') && !closed.check(address, 'ipv6');
}

const refused = (host) => Object.assign(new Error(`${host} is not a public address`), { code: 'ERR_PRIVATE_ADDRESS', retry: false });

/** Like dns.lookup(), for the option `lookup` of a request. It runs for each connection, so a name cannot change its address after a check. */
function lookupPublic(hostname, options, callback) {
    dns.lookup(hostname, { ...options, all: true }, (err, found) => {
        if (err) return callback(err);
        const addresses = found.filter(({ address }) => isPublic(address));
        if (addresses.length === 0) return callback(refused(hostname));
        return options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
    });
}

module.exports = { isPublic, lookupPublic };
