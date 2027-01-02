# Speed

Compares RapidfyJS with Express 5 for the same requests. Both answer with the same data, and both check it where the table says so.

![Requests per second of RapidfyJS and Express 5.3, with the numbers of the table below](../docs/images/express-speed-all.png)

| Requests per second | RapidfyJS | Express 5.3 | Times | Lowest and highest round |
| --- | ---: | ---: | ---: | --- |
| Short JSON answer | 43,978 | 10,479 | 4.2 | 35,790 to 51,603, 8,271 to 13,398 |
| Parameter and query | 42,762 | 11,786 | 3.6 | 25,682 to 45,504, 8,645 to 12,507 |
| 10 middleware functions | 34,388 | 6,984 | 4.9 | 30,729 to 42,120, 6,384 to 8,157 |
| 300 routes | 37,481 | 9,118 | 4.1 | 34,082 to 50,420, 8,696 to 12,091 |
| JSON body | 24,968 | 8,382 | 3.0 | 22,392 to 30,053, 6,197 to 9,045 |
| JSON body with validation (Express with zod) | 25,428 | 7,902 | 3.2 | 24,108 to 26,079, 6,450 to 8,509 |
| JSON body with a list of 1,000 entries, validated (Express with zod) | 2,408 | 1,760 | 1.4 | 1,310 to 2,620, 1,436 to 2,201 |
| Large JSON answer, 500 entries | 2,797 | 2,267 | 1.2 | 1,894 to 3,152, 2,075 to 2,515 |
| File of 10 KB | 12,091 | 5,038 | 2.4 | 11,170 to 12,686, 3,758 to 6,405 |
| Upload of 1 MB (Express with multer) | 379 | 259 | 1.5 | 318 to 393, 244 to 306 |

Node.js without a framework, short JSON answer: 45,268

Measured on 2 January 2027 with version 2.6.0, on a cloud machine (Intel Xeon, 2.1 GHz) with Node.js 22.24. Rounds on such a machine differ by 25% and more, so do not read anything into small differences: RapidfyJS is not faster than Node.js itself.

## How it is measured

* The server runs on one CPU core with `NODE_ENV=production`. [`wrk`](https://github.com/wg/wrk) sends the requests from two other cores of the same machine, with 64 connections (8 for uploads).
* Every scenario starts a new server, warms it up for one second, and measures for three. The table shows the median of five rounds, and the two take turns at going first.
* `ETag` and `X-Powered-By` are off in Express, because RapidfyJS does not send them by default. That makes Express faster.
* Express uses `zod` for validation and `multer` for uploads.
* The number for Node.js without a framework shows how fast this machine is. Compare the columns with each other, not with numbers from other machines.

The scenarios are small on purpose, to show the time that the framework itself takes. In an application that waits for a database, the difference is smaller.

## Run it yourself

You need Linux with 4 CPU cores and `wrk` (`apt install wrk`). In a copy of this repository:

```bash
npm ci
cd benchmark
npm ci
node run.js                                       # Everything, about 9 minutes
node run.js --rounds 2 --seconds 2 json validate  # A part of it
```

The code of the servers is in [`rapidfy.js`](rapidfy.js) and [`express.js`](express.js). To measure another version, set `RAPIDFY` to its folder.

## Queries

`queries.js` compares `sql` and `table()` with calling the database driver directly. It needs a running PostgreSQL or MySQL, and its first lines say how to start it.
