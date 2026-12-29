# Security policy

## Supported versions

| Version | Security fixes |
| ------- | -------------- |
| 2.x (beta included) | Yes, in the newest release |
| 1.x | No, please move to 2.x |

Several security problems of 1.x are fixed in 2.0 only. The [changelog](CHANGELOG.md) lists them.

## Reporting a vulnerability

Please do not open a public issue or pull request. [Report it privately](https://github.com/KimmyLps/rapidfy-js/security/advisories/new) with:

- the version of RapidfyJS and Node.js
- the code or request that shows the problem
- what an attacker could do with it

The maintainer discusses the report with you there, prepares a fix, and publishes an advisory together with the fixed release. You are credited unless you prefer not to be.

## What counts

Problems in the code of this package count, for example a request that crashes the server, or one that gets past a login, a validation or an upload limit. For a problem in a dependency, please report it to that project first, and tell us if RapidfyJS has to change too.
