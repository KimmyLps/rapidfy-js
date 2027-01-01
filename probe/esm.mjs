import rapidfyJs from '../index.js';
const app = rapidfyJs({});
app.get('/', () => { throw new Error('boom'); });
const s = app.listen(0, '127.0.0.1', async () => {
  const t = await (await fetch(`http://127.0.0.1:${s.address().port}/`, { headers: { accept: 'text/html' } })).text();
  console.log(t.slice(t.indexOf('<main>'), t.indexOf('<main>') + 900)); process.exit();
});
