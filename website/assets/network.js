'use strict';

/*
 * The background: a transit network that draws itself, with trains that run on it.
 * Nothing here carries information, so it stops for people who ask for less motion, in a hidden tab and out of view.
 */
{
    const canvas = document.querySelector('.backdrop canvas');
    const root = document.documentElement;
    const context = canvas.getContext('2d');
    const only = canvas.dataset.line; // On a guide: the line of this page. The others stay grey.

    /*
     * Lines on a grid, drawn from left to right. x counts from the right edge, because the text is on the left.
     * They only run straight or at 45 degrees, as on a real map.
     */
    const LINES = [
        [[60, 10], [22, 10], [18, 6], [8, 6], [4, 2], [-3, 2]],
        [[60, 3], [20, 3], [13, 10], [-3, 10]],
        [[12, -3], [12, 4], [7, 9], [7, 20]],
        [[60, 12], [16, 12], [9, 5], [4, 5], [-3, 12]],
        [[60, 7], [25, 7], [20, 2], [10, 2], [3, 9], [-3, 9]],
    ];
    const STEP = 3; // Pixels between two points of a path
    const SPEED = 120; // Pixels per second
    const INTRO = 2.2; // Seconds until the lines are drawn

    let width;
    let height;
    let lines = [];
    let stations = [];
    let quiet; // The network at rest
    let bright; // The same in full colour, seen around the pointer
    const spot = document.createElement('canvas');
    const pointer = { x: 0, y: 0, strength: 0, target: 0 };

    const css = (element, name) => getComputedStyle(element).getPropertyValue(name).trim();

    function colours() {
        const probe = document.createElement('i');
        canvas.parentNode.append(probe);
        const list = LINES.map((_, line) => {
            probe.dataset.line = line;
            return css(probe, '--c');
        });
        probe.remove();
        return list;
    }

    /** Points at equal distances along the corners, with round bends. */
    function trace(corners) {
        const points = [];
        const path = [corners[0]];
        for (let i = 1; i < corners.length - 1; i++) {
            const [from, at, to] = [corners[i - 1], corners[i], corners[i + 1]];
            const toward = ([x, y]) => {
                const length = Math.hypot(x - at[0], y - at[1]);
                const part = Math.min(28, length / 2) / length;
                return [at[0] + (x - at[0]) * part, at[1] + (y - at[1]) * part];
            };
            const [start, end] = [toward(from), toward(to)];
            for (let t = 0; t <= 1; t += .1) {
                path.push([0, 1].map((axis) => (1 - t) ** 2 * start[axis] + 2 * t * (1 - t) * at[axis] + t ** 2 * end[axis]));
            }
        }
        path.push(corners.at(-1));
        let rest = 0;
        for (let i = 1; i < path.length; i++) {
            const [[x1, y1], [x2, y2]] = [path[i - 1], path[i]];
            const length = Math.hypot(x2 - x1, y2 - y1);
            for (; rest < length; rest += STEP) points.push([x1 + (x2 - x1) * rest / length, y1 + (y2 - y1) * rest / length]);
            rest -= length;
        }
        return points;
    }

    function crossing([a, b], [c, d]) {
        const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
        const cross = rx * sy - ry * sx;
        if (!cross) return null;
        const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross;
        const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / cross;
        return t > 0 && t < 1 && u > 0 && u < 1 ? [a[0] + rx * t, a[1] + ry * t] : null;
    }

    function layout() {
        const size = canvas.getBoundingClientRect();
        [width, height] = [size.width, size.height];
        const scale = Math.min(devicePixelRatio || 1, 2);
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        context.setTransform(scale, 0, 0, scale, 0, 0);

        const unit = Math.max(30, Math.min(height / 12.5, 52));
        const list = colours();
        const neutral = css(root, '--rule');
        lines = LINES.map((corners, line) => {
            const places = corners.map(([x, y]) => [width - x * unit, y * unit]);
            const points = trace(places).filter(([x]) => x > -40);
            const isGrey = only !== undefined && Number(only) !== line;
            return { line, places, points, colour: isGrey ? neutral : list[line], isGrey, trains: [] };
        });

        // Where two lines meet, people change trains. The others are ordinary stops.
        stations = [];
        const add = (x, y, line, isBig) => {
            if (x < -20 || x > width + 20 || stations.some((other) => Math.hypot(other.x - x, other.y - y) < unit * 1.2)) return;
            stations.push({ x, y, line, isBig, glow: 0 });
        };
        const segments = lines.flatMap(({ line, places }) => places.slice(1).map((to, index) => ({ line, ends: [places[index], to] })));
        for (const one of segments) {
            for (const two of segments) {
                const at = one.line < two.line && crossing(one.ends, two.ends);
                if (at) add(...at, Number(only) === two.line ? two.line : one.line, true);
            }
        }
        for (const { line, points } of lines) for (let i = 50; i < points.length; i += Math.round(unit * 4 / STEP)) add(...points[i], line, false);
        for (const { line, points } of lines) {
            lines[line].stops = stations.map((station) => {
                let [at, least] = [0, 7];
                points.forEach(([x, y], index) => {
                    const distance = Math.hypot(x - station.x, y - station.y);
                    if (distance < least) [at, least] = [index, distance];
                });
                return at && { at, station };
            }).filter(Boolean);
            const count = lines[line].isGrey ? 0 : only === undefined ? Math.max(1, Math.round(points.length * STEP / 1100)) : 2;
            lines[line].trains = Array.from({ length: count }, (_, index) => ({ at: points.length * (index + .35 + line * .13) / count, speed: SPEED * (1 + (line % 3) * .18) }));
        }

        const layer = (draw) => {
            const copy = document.createElement('canvas');
            [copy.width, copy.height] = [canvas.width, canvas.height];
            const target = copy.getContext('2d');
            target.setTransform(scale, 0, 0, scale, 0, 0);
            draw(target);
            return copy;
        };
        quiet = layer((target) => drawNetwork(target, 1, only === undefined ? .3 : .55));
        bright = layer((target) => drawNetwork(target, 1, 1));
        spot.width = spot.height = Math.round(440 * scale);
    }

    function drawNetwork(target, progress, strength) {
        const page = css(root, '--page');
        target.lineWidth = 5;
        target.lineJoin = target.lineCap = 'round';
        target.globalAlpha = strength;
        for (const { points, colour, line } of lines) {
            const shown = Math.min(1, Math.max(0, progress * 1.5 - line * .1));
            const end = Math.floor(points.length * (1 - (1 - shown) ** 3));
            if (end < 2) continue;
            target.strokeStyle = colour;
            target.beginPath();
            for (let i = 0; i < end; i++) target.lineTo(...points[i]);
            target.stroke();
        }
        for (const { x, y, line, isBig } of stations) {
            const size = Math.min(1, Math.max(0, progress * 2.4 - 1 - x / width * .4));
            if (!size) continue;
            target.beginPath();
            target.arc(x, y, (isBig ? 9 : 5.5) * size, 0, 7);
            target.globalAlpha = 1;
            target.fillStyle = page;
            target.fill();
            target.globalAlpha = strength;
            target.lineWidth = isBig ? 4 : 3;
            target.strokeStyle = lines[line].colour;
            target.stroke();
        }
        target.globalAlpha = 1;
    }

    /** A bright head with a tail that fades out along the line. */
    function drawTrain({ points, colour }, { at }, strength) {
        const head = Math.floor(at);
        const clear = `${colour}00`; // The same colour: "transparent" is black, which turns the end of a fade grey
        const from = Math.max(0, head - 54);
        const to = Math.min(head, points.length - 1);
        if (to - from > 1) {
            const fade = context.createLinearGradient(...points[from], ...points[to]);
            fade.addColorStop(0, clear);
            fade.addColorStop(1, colour);
            context.globalAlpha = strength;
            context.strokeStyle = fade;
            context.lineWidth = 5;
            context.lineCap = 'butt';
            context.beginPath();
            for (let i = from; i <= to; i++) context.lineTo(...points[i]);
            context.stroke();
        }
        if (!points[head]) return;
        const [x, y] = points[head];
        const halo = context.createRadialGradient(x, y, 0, x, y, 26);
        halo.addColorStop(0, colour);
        halo.addColorStop(1, clear);
        context.globalAlpha = strength * .35;
        context.fillStyle = halo;
        context.fillRect(x - 26, y - 26, 52, 52);
        context.globalAlpha = strength;
        context.fillStyle = colour;
        context.beginPath();
        context.arc(x, y, 5, 0, 7);
        context.fill();
    }

    /** The network in full colour, in a soft circle around the pointer. */
    function drawSpot() {
        const scale = canvas.width / width;
        const size = spot.width;
        const target = spot.getContext('2d');
        const [left, top] = [pointer.x * scale - size / 2, pointer.y * scale - size / 2];
        target.globalCompositeOperation = 'source-over';
        target.clearRect(0, 0, size, size);
        target.drawImage(bright, -left, -top);
        target.globalCompositeOperation = 'destination-in';
        const circle = target.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        circle.addColorStop(0, '#000');
        circle.addColorStop(1, 'transparent');
        target.fillStyle = circle;
        target.fillRect(0, 0, size, size);
        context.globalAlpha = pointer.strength * .85;
        context.drawImage(spot, left / scale, top / scale, size / scale, size / scale);
        context.globalAlpha = 1;
    }

    function draw(seconds) {
        context.clearRect(0, 0, width, height);
        const progress = Math.min(1, age / INTRO);
        if (progress < 1) drawNetwork(context, progress, only === undefined ? .3 : .55);
        else context.drawImage(quiet, 0, 0, width, height);

        pointer.strength += (pointer.target - pointer.strength) * Math.min(1, seconds * 6);
        if (progress === 1 && pointer.strength > .01) drawSpot();

        const strength = Math.min(1, Math.max(0, age - INTRO * .7));
        for (const line of lines) {
            for (const train of line.trains) {
                const before = train.at;
                train.at += train.speed * seconds / STEP;
                for (const { at, station } of line.stops) if (before < at && train.at >= at) station.glow = 1;
                if (train.at > line.points.length + 60) train.at = 0;
                if (strength) drawTrain(line, train, strength);
            }
        }
        // A station answers when a train arrives.
        for (const station of stations) {
            if (station.glow <= 0) continue;
            const radius = station.isBig ? 9 : 5.5;
            context.globalAlpha = station.glow * strength;
            context.strokeStyle = lines[station.line].colour;
            context.lineWidth = 2;
            context.beginPath();
            context.arc(station.x, station.y, radius + (1 - station.glow) * 20, 0, 7);
            context.stroke();
            station.glow -= seconds * 1.1;
        }
        context.globalAlpha = 1;
    }

    // ---------------------------------------------------------------- When it runs
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    const button = document.querySelector('.motion');
    let choice; // 'on' or 'off', if the visitor used the button
    try { choice = localStorage.getItem('motion'); } catch { /* Private window */ }
    let age = 0;
    let last = 0;
    let frame = 0;
    let isVisible = true;
    const isOn = () => (choice ? choice === 'on' : !calm.matches);

    function tick(now) {
        const seconds = Math.min(.05, last ? (now - last) / 1000 : 0);
        last = now;
        age += seconds;
        draw(seconds);
        frame = requestAnimationFrame(tick);
    }

    function update() {
        const runs = isOn() && isVisible && !document.hidden;
        root.dataset.motion = isOn() ? 'on' : 'off';
        button?.setAttribute('aria-pressed', !isOn());
        cancelAnimationFrame(frame);
        last = 0;
        if (runs) frame = requestAnimationFrame(tick);
        else if (!isOn()) {
            age = Math.max(age, INTRO * 2); // Everything is there at once, and rests
            draw(0);
        }
    }

    function reset() {
        layout();
        if (!isOn()) update();
    }

    layout();
    update();
    new ResizeObserver(() => {
        const size = canvas.getBoundingClientRect();
        if (Math.abs(size.width - width) > 1 || Math.abs(size.height - height) > 1) reset();
    }).observe(canvas);
    new MutationObserver(reset).observe(root, { attributeFilter: ['data-theme'] });
    new IntersectionObserver(([entry]) => { isVisible = entry.isIntersecting; update(); }).observe(canvas);
    document.addEventListener('visibilitychange', update);
    calm.addEventListener('change', update);
    button?.addEventListener('click', () => {
        choice = isOn() ? 'off' : 'on';
        try { localStorage.setItem('motion', choice); } catch { /* Private window */ }
        update();
    });
    addEventListener('pointermove', (event) => {
        if (event.pointerType !== 'mouse') return;
        const box = canvas.getBoundingClientRect();
        [pointer.x, pointer.y] = [event.clientX - box.left, event.clientY - box.top];
        pointer.target = pointer.y < box.height && pointer.x > 0 ? 1 : 0;
    }, { passive: true });
    root.addEventListener('pointerleave', () => { pointer.target = 0; });
}
