'use strict';

const parseSchedule = require('../src/jobs/schedule');

const times = (schedule, timezone, from, count) => {
    const { next } = parseSchedule(schedule, timezone);
    const result = [];
    for (let time = Date.parse(from); result.length < count;) {
        time = next(time);
        result.push(new Date(time).toISOString().slice(0, 16));
    }
    return result;
};

test('a time of the day is in the given time zone', () => {
    expect(times('0 8 * * *', 'Asia/Bangkok', '2026-12-30T01:00:00Z', 2)).toEqual(['2026-12-31T01:00', '2027-01-01T01:00']);
    expect(times('0 8 * * *', 'Asia/Bangkok', '2026-12-30T00:59:59.999Z', 1)).toEqual(['2026-12-30T01:00']);
    expect(times('30 5 * * *', 'Asia/Kolkata', '2026-01-01T00:00:00Z', 1)).toEqual(['2026-01-02T00:00']);
});

test('steps, ranges, lists and names', () => {
    expect(times('*/20 9-10 * * *', 'UTC', '2026-01-01T09:30:00Z', 5)).toEqual(['2026-01-01T09:40', '2026-01-01T10:00', '2026-01-01T10:20', '2026-01-01T10:40', '2026-01-02T09:00']);
    expect(times('5,50 0 * * *', 'UTC', '2026-01-01T00:05:00Z', 2)).toEqual(['2026-01-01T00:50', '2026-01-02T00:05']);
    expect(times('10/25 0 * * *', 'UTC', '2026-01-01T00:00:00Z', 2)).toEqual(['2026-01-01T00:10', '2026-01-01T00:35']);
    // January 2, 2026 is a Friday.
    expect(times('0 0 * * MON-fri', 'UTC', '2026-01-01T12:00:00Z', 2)).toEqual(['2026-01-02T00:00', '2026-01-05T00:00']);
    expect(times('0 0 * * 7', 'UTC', '2026-01-01T12:00:00Z', 1)).toEqual(times('0 0 * * sun', 'UTC', '2026-01-01T12:00:00Z', 1));
    expect(times('0 0 1 jan,jul *', 'UTC', '2026-01-01T00:00:00Z', 2)).toEqual(['2026-07-01T00:00', '2027-01-01T00:00']);
});

test('the day of the month or of the week is enough when both are given', () => {
    expect(times('0 0 13 * fri', 'UTC', '2026-01-08T00:00:00Z', 3)).toEqual(['2026-01-09T00:00', '2026-01-13T00:00', '2026-01-16T00:00']);
});

test('rare days are found, impossible ones are refused', () => {
    expect(times('0 0 29 2 *', 'UTC', '2096-03-01T00:00:00Z', 1)).toEqual(['2104-02-29T00:00']);
    expect(times('0 0 31 * *', 'UTC', '2026-01-31T00:00:00Z', 2)).toEqual(['2026-03-31T00:00', '2026-05-31T00:00']);
    expect(() => parseSchedule('0 0 30 2 *')).toThrow('never happens');
});

test('when the clocks go forward, a missing time moves by an hour', () => {
    // Berlin, March 29, 2026: 02:00 becomes 03:00, at 01:00 UTC.
    expect(times('30 2 * * *', 'Europe/Berlin', '2026-03-28T00:00:00Z', 3)).toEqual(['2026-03-28T01:30', '2026-03-29T01:30', '2026-03-30T00:30']);
    expect(times('*/30 * * * *', 'Europe/Berlin', '2026-03-29T00:00:00Z', 4)).toEqual(['2026-03-29T00:30', '2026-03-29T01:00', '2026-03-29T01:30', '2026-03-29T02:00']);
});

test('when the clocks go back, a daily job runs once and an hourly one every hour', () => {
    // Berlin, October 25, 2026: 03:00 becomes 02:00, at 01:00 UTC.
    expect(times('30 2 * * *', 'Europe/Berlin', '2026-10-24T12:00:00Z', 2)).toEqual(['2026-10-25T00:30', '2026-10-26T01:30']);
    expect(times('30 * * * *', 'Europe/Berlin', '2026-10-24T23:45:00Z', 3)).toEqual(['2026-10-25T00:30', '2026-10-25T01:30', '2026-10-25T02:30']);
});

test('a duration gives the same times on every server', () => {
    expect(times('15m', undefined, '2026-01-01T00:07:12Z', 2)).toEqual(['2026-01-01T00:15', '2026-01-01T00:30']);
});

test.each([
    ['* * * *', 'five fields'], ['60 * * * *', "'60' is not a valid minute"], ['* * 0 * *', 'valid day'], ['*/0 * * * *', 'valid minute'], ['5-1 * * * *', 'valid minute'],
    ['* * * foo *', 'valid month'], ['1.5 * * * *', 'valid minute'], ['0m', 'schedule must be'], ['5w', 'schedule must be'], [5, 'must be a text'],
])('refuses %s', (schedule, message) => {
    expect(() => parseSchedule(schedule, 'UTC')).toThrow(message);
});

test('refuses an unknown time zone', () => {
    expect(() => parseSchedule('0 8 * * *', 'Asia/Nowhere')).toThrow('Asia/Nowhere');
});
