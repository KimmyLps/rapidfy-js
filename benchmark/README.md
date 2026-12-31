# Speed

Compares RapidfyJS with Express 5 for the same requests. Both answer with the same data, and both check it where the table says so.

![Requests per second of RapidfyJS and Express 5.3, with the numbers of the table below](../docs/images/express-speed-all.png)

| Requests per second | RapidfyJS | Express 5.3 | Times | Lowest and highest round |
| --- | ---: | ---: | ---: | --- |
| Short JSON answer | 42,892 | 11,278 | 3.8 | 37,087 to 46,831, 10,384 to 11,918 |
| Parameter and query | 36,758 | 11,036 | 3.3 | 33,757 to 42,300, 9,122 to 12,521 |
| 10 middleware functions | 32,768 | 7,199 | 4.6 | 29,887 to 36,367, 6,901 to 8,242 |
| 300 routes | 36,315 | 9,673 | 3.8 | 35,817 to 37,586, 7,975 to 11,659 |
| JSON body | 30,252 | 7,837 | 3.9 | 28,201 to 32,320, 6,469 to 8,681 |
| JSON body with validation (Express with zod) | 27,408 | 7,403 | 3.7 | 23,363 to 29,510, 5,452 to 8,569 |
| JSON body with a list of 1,000 entries, validated (Express with zod) | 2,827 | 1,786 | 1.6 | 1,746 to 3,007, 1,366 to 2,251 |
| Large JSON answer, 500 entries | 2,669 | 2,568 | 1.0 | 2,426 to 3,088, 1,890 to 2,774 |
| File of 10 KB | 13,290 | 5,254 | 2.5 | 10,809 to 14,220, 5,114 to 5,957 |
| Upload of 1 MB (Express with multer) | 395 | 292 | 1.4 | 377 to 403, 276 to 315 |

Node.js without a framework, short JSON answer: 40,624

Measured on 30 December 2026 with version 2.2.0, on a cloud machine (Intel Xeon, 2.3 GHz) with Node.js 22.24. Rounds on such a machine differ by 25% and more, so do not read anything into small differences: RapidfyJS is not faster than Node.js itself.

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
