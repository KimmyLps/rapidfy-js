'use strict';

const [join, send, messages, status] = ['join', 'send', 'messages', 'status'].map((id) => document.getElementById(id));
let socket;

function show({ from, text }) {
    const item = document.createElement('li');
    if (from) {
        const name = document.createElement('strong');
        name.textContent = `${from}: `;
        item.append(name);
    } else {
        item.className = 'notice';
    }
    item.append(text);
    messages.append(item);
    item.scrollIntoView();
}

join.addEventListener('submit', (event) => {
    event.preventDefault();
    const { name, room } = Object.fromEntries(new FormData(join));
    const url = new URL(`/chat/${encodeURIComponent(room)}`, location.href);
    url.protocol = url.protocol.replace('http', 'ws');
    url.searchParams.set('name', name);

    status.textContent = 'Connecting';
    socket = new WebSocket(url);
    socket.onopen = () => {
        status.textContent = room;
        join.hidden = true;
        messages.hidden = send.hidden = false;
        send.elements.text.focus();
    };
    socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.people) status.textContent = `${room}, ${message.people} online`;
        else show(message);
    };
    socket.onclose = ({ reason }) => {
        status.textContent = reason || 'Disconnected';
        join.hidden = false;
        send.hidden = true;
    };
});

send.addEventListener('submit', (event) => {
    event.preventDefault();
    socket.send(JSON.stringify({ text: send.elements.text.value }));
    send.reset();
});
