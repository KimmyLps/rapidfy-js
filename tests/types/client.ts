import { createClient, ApiError, type Schemas, type Input, type Output } from './client/api.js';

const api = createClient({ baseUrl: 'https://api.example.com', headers: async () => ({ authorization: 'Bearer a' }) });

export async function use(file: File) {
    const orders = await api.get('/orders', { query: { status: 'open', page: 2, tags: ['a'] } });
    const total: number = orders.total;
    const note: string | null | undefined = orders.data?.[0]?.note;
    await api.get('/orders');
    // @ts-expect-error Not one of the choices.
    await api.get('/orders', { query: { status: 'lost' } });
    // @ts-expect-error No such route.
    await api.get('/ordres');
    // @ts-expect-error Hidden routes are left out.
    await api.get('/secret');

    const created = await api.post('/orders', { body: { customer: { email: 'a@b.co' }, items: [{ sku: 'a' }] }, headers: { 'x-a': '1' }, signal: AbortSignal.timeout(5) });
    created.id.toFixed();
    // @ts-expect-error The answer has no such field.
    created.uuid;
    // @ts-expect-error The customer is missing.
    await api.post('/orders', { body: { items: [] } });
    // @ts-expect-error The body is missing.
    await api.post('/orders');

    const nothing: undefined = await api.delete('/orders/:id', { params: { id: 1 } });
    // @ts-expect-error The rules ask for a number.
    await api.delete('/orders/:id', { params: { id: 'a' } });
    // @ts-expect-error The parameter is missing.
    await api.get('/files/:name');
    await api.get('/files/:name', { params: { name: 5 } });
    await api.put('/photos/:id', { params: { id: 1 }, body: { title: 'a', files: [file] } });
    await api.put('/photos/:id', { params: { id: 1 }, body: new FormData() });
    const key = crypto.randomUUID();
    await api.post('/payments', { body: { amount: 1 }, headers: { 'Idempotency-Key': key, 'x-a': '1' }, signal: AbortSignal.timeout(5) });
    await api.post('/payments', { body: { amount: 1 }, headers: { 'idempotency-key': key } });
    await api.post('/payments', { body: { amount: 1 }, headers: new Headers({ 'Idempotency-Key': key }) });
    await api.post('/payments', { body: { amount: 1 }, headers: [['Idempotency-Key', key]] });
    // @ts-expect-error The key is missing.
    await api.post('/payments', { body: { amount: 1 } });
    // @ts-expect-error The key is missing among the headers.
    await api.post('/payments', { body: { amount: 1 }, headers: { 'x-a': '1' } });
    await api.post('/drafts');
    await api.post('/drafts', { headers: { 'x-a': '1' } });
    const text: string = await api.patch('/text', { body: 'a' });
    const pet: Schemas['Pet'] = await api.get('/pets');
    const color: 'black' | "cat's" | 3 | undefined = pet.parent?.['fur-color'];

    type NewOrder = Input<'post', '/orders'>['body'];
    const email = (order: NewOrder): string => order.customer.email;
    const id = (order: Output<'post', '/orders'>): number => order.id;
    try {
        await api.get('/pets');
    } catch (err) {
        if (err instanceof ApiError) err.errors.name?.[0]?.trim();
    }
    return { total, note, nothing, text, color, email, id };
}
