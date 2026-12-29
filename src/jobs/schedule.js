'use strict';

const parseDuration = require('../utils/duration');

const MINUTE = 60000;
const DAY = 86400000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const FIELDS = [
    { name: 'minute', min: 0, max: 59 },
    { name: 'hour', min: 0, max: 23 },
    { name: 'day', min: 1, max: 31 },
    { name: 'month', min: 1, max: 12, words: MONTHS },
    { name: 'weekday', min: 0, max: 7, words: WEEKDAYS },
];
// February 29 can be eight years away, as from 2096 to 2104.
const MAX_DAYS = 366 * 8 + 1;

/** Reads one field, such as "5", "1-5", "mon,wed" or "0-30/10", into the set of its values. */
function parseField(text, { name, min, max, words }, schedule) {
    const fail = () => { throw new TypeError(`Schedule '${schedule}': '${text}' is not a valid ${name}`); };
    const toNumber = (value) => {
        const index = words ? words.indexOf(value.toLowerCase()) : -1;
        const number = index === -1 ? Number(value) : index + min;
        return /^\d+$/.test(value) || index !== -1 ? number : fail();
    };
    const values = new Set();
    for (const part of text.split(',')) {
        const match = /^(?:\*|([^-/*]+)(?:-([^-/*]+))?)(?:\/(\d+))?$/.exec(part) || fail();
        const step = match[3] === undefined ? 1 : Number(match[3]);
        const from = match[1] === undefined ? min : toNumber(match[1]);
        let to = from;
        if (match[2] !== undefined) to = toNumber(match[2]);
        else if (match[1] === undefined || match[3] !== undefined) to = max;
        if (step < 1 || from < min || to > max || from > to) fail();
        for (let value = from; value <= to; value += step) values.add(value);
    }
    return values;
}

/** Returns how far the clocks of a time zone are ahead of UTC at a moment, in milliseconds. */
function createOffset(timezone) {
    const format = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    return (time) => {
        const parts = {};
        for (const { type, value } of format.formatToParts(time)) parts[type] = Number(value);
        const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
        return local - Math.floor(time / 1000) * 1000;
    };
}

/**
 * Times described by a cron expression with five fields.
 * When the clocks go forward, a time that does not exist moves by the same hour. When they go back, a time that exists
 * twice counts once, unless the schedule runs in every hour.
 */
function parseCron(text, timezone) {
    const parts = text.trim().split(/\s+/);
    if (parts.length !== FIELDS.length) {
        throw new TypeError(`Schedule '${text}' must be a duration such as '15m', or have five fields: minute, hour, day, month and weekday`);
    }
    const [minutes, hours, days, months, weekdays] = parts.map((part, i) => parseField(part, FIELDS[i], text));
    if (weekdays.has(7)) weekdays.add(0);
    // As in every cron: if both the day and the weekday are limited, one of them is enough.
    const isEither = !parts[2].startsWith('*') && !parts[4].startsWith('*');
    const isEveryHour = hours.size === 24;
    const minutesOfDay = [...hours].flatMap((hour) => [...minutes].map((minute) => hour * 60 + minute)).sort((a, b) => a - b);
    const offset = createOffset(timezone);

    const matches = (date) => {
        if (!months.has(date.getUTCMonth() + 1)) return false;
        const isDay = days.has(date.getUTCDate());
        const isWeekday = weekdays.has(date.getUTCDay());
        return isEither ? isDay || isWeekday : isDay && isWeekday;
    };

    /** The moments of a day, given as its midnight on a clock that shows UTC. */
    function timesOf(day) {
        const before = offset(day - DAY);
        const after = offset(day + 2 * DAY);
        if (before === after) return minutesOfDay.map((minute) => day + minute * MINUTE - before);
        const times = new Set();
        for (const minute of minutesOfDay) {
            const local = day + minute * MINUTE;
            const real = [...new Set([local - before, local - after])].filter((time) => time + offset(time) === local).sort((a, b) => a - b);
            if (real.length === 0) times.add(local - before);
            else for (const time of isEveryHour ? real : real.slice(0, 1)) times.add(time);
        }
        return [...times].sort((a, b) => a - b);
    }

    return (after) => {
        const today = Math.floor((after + offset(after)) / DAY) * DAY;
        for (let i = -1; i <= MAX_DAYS; i++) {
            const day = today + i * DAY;
            const found = matches(new Date(day)) && timesOf(day).find((time) => time > after);
            if (found) return found;
        }
        throw new TypeError(`Schedule '${text}' never happens`);
    };
}

/**
 * Reads a schedule: a cron expression such as '0 8 * * mon-fri', or a duration such as '15m'.
 * @returns {{ key: string, next: (after: number) => number }} `key` changes when the schedule does.
 */
function parseSchedule(schedule, timezone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
    if (typeof schedule !== 'string') throw new TypeError(`A schedule must be a text such as '0 8 * * *' or '15m', received ${schedule}`);
    if (/^\d+[a-z]$/.test(schedule)) {
        // Counted from a fixed moment, so that all servers arrive at the same times.
        const interval = parseDuration(schedule, 'schedule') * 1000;
        return { key: schedule, next: (after) => (Math.floor(after / interval) + 1) * interval };
    }
    const next = parseCron(schedule, timezone);
    next(Date.now()); // Reports a day that does not exist, such as February 30, at start-up.
    return { key: `${schedule} ${timezone}`, next };
}

module.exports = parseSchedule;
