'use strict';

const path = require('path');
const rapidfyJs = require('rapidfy-js');
const notes = require('./routes/notes');

const app = rapidfyJs();

app.use(rapidfyJs.logger());
app.use(rapidfyJs.secureHeaders());
app.use(rapidfyJs.compress());
app.use(rapidfyJs.json());
app.use(rapidfyJs.static(path.join(__dirname, 'public')));

app.use('/api', notes);

app.docs({ info: { title: '{{name}}', version: '1.0.0' } });
app.enableGracefulShutdown();

const port = process.env.PORT || 3000;
app.listen(port, () => {
    console.log(`Open http://localhost:${port} or the API documentation at http://localhost:${port}/docs`);
});
