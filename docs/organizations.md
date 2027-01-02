# Organizations, roles and owners

In a project from `npx rapidfy-js new`, files, API keys, webhooks and the audit log belong to an owner. There are three kinds, and you can add your own:

| Owner | Routes | For example |
| --- | --- | --- |
| A user | `/api/files`, `/api/api-keys`, `/api/webhooks`, `/api/audit-log` | The notes and the profile picture of one person |
| An organization | The same below `/api/organizations/:organizationId` | A customer of a SaaS, a department, a shop on a marketplace |
| The application itself | The same below `/api/admin`, for the people in `ADMIN_EMAILS` | The accounting system of your company |
| [Your own kind](#an-owner-of-your-own) | Where you want | A project, a branch, a device |

Which one fits:

| You build | Use |
| --- | --- |
| An application where everybody works alone | Users. You need nothing of this page |
| A SaaS | An organization for each customer. A person can be in several, with another role in each |
| A system for one company | An organization for each department, or a single one for everybody. The application itself for what belongs to nobody in particular |
| A marketplace | An organization for each shop, and the application itself for those who run the marketplace |
| An API that only other systems call | Keys of the application itself for your own systems, and of organizations for those of customers |

Something belongs to the organization and not to whoever created it. So when a person leaves, its keys, webhooks and files stay.

## Members and invitations

| Route | |
| --- | --- |
| `GET`, `POST /api/organizations` | Lists those of the user with the role in each, or creates one. Whoever creates it is its owner |
| `GET`, `PATCH`, `DELETE /api/organizations/:organizationId` | Shows, renames or deletes one |
| `GET .../members` | Lists the members |
| `PATCH .../members/:userId` | Gives a member another `role` |
| `DELETE .../members/:userId` | Removes a member. With your own id, you leave |
| `GET`, `POST .../invitations` | Lists the open invitations, or invites an `email` with a `role` |
| `DELETE .../invitations/:invitationId` | Withdraws one |
| `GET /api/invitations` | The invitations for the user who is logged in |
| `POST /api/invitations/:invitationId/accept` | Accepts one |
| `DELETE /api/invitations/:invitationId` | Declines one |
| `GET .../roles`, `PUT`, `DELETE .../roles/:role` | Lists the roles, or creates, changes and deletes one |

An invitation goes to an address, whether it has an account or not, and works for 7 days. Only a person who has confirmed this address can accept it. The email leads to `APP_URL`, where your page shows `GET /api/invitations`.

## Roles and permissions

Every organization has three roles, and can make others from the same permissions. They are in `src/permissions.js`:

| | Files | Members and roles | Keys and webhooks | Audit log | Rename | Delete |
| --- | --- | --- | --- | --- | --- | --- |
| `owner` | All | Yes | Yes | Yes | Yes | Yes |
| `admin` | All | Yes, except owners | Yes | Yes | Yes | No |
| `member` | Adds files, and changes their own | Sees them | No | No | No | No |

```http
PUT /api/organizations/<id>/roles/developer

{ "permissions": ["files:read", "api-keys:read", "api-keys:write", "webhooks:read", "webhooks:write"] }
```

* A change counts for the next request, because the role is in the database and not in the token.
* **Nobody can hand out more than they have**, neither with a role nor with a key. So only an owner can make or remove an owner, and a developer without `files:write` cannot create a key that has it.
* Whoever has `webhooks:write` receives the content of events. Give it only to people who may see that content.
* For other roles in every organization, change `ROLES`.

## What happens when

| | |
| --- | --- |
| A member leaves or is removed | They are out at once, and the invitations they have sent end. **Keys they have seen go on working**, so replace them: the list shows who created each one |
| The organization gets another owner | Make a member an `owner`, who can then change your role. There is always at least one owner, also if the last two leave at the same moment |
| An organization is deleted | Nobody gets in any more, and its keys and webhooks are gone. The rest follows after 7 days. Until then, `UPDATE organizations SET deleted_at = NULL WHERE id = '...'` brings it back, without the keys and webhooks |
| An account is deleted | There is no route for it. If you delete the row in `users`, what belongs to this user goes too, and a job removes the content of the files. If this user is the only owner of an organization, make somebody else one first |
| A key has to change | `POST .../api-keys/:id/replace` creates a new one. The old one works for another 24 hours, or for as many `hours` as you say: 0 if it has leaked |
| The secret of a webhook has to change | `POST .../webhooks/:id/secret` does the same. During these hours, each request has a signature with both secrets |
| A receiver does not answer for two days | The webhook is turned off, and those who can turn it on again get an email |
| You want to know who it was | `GET .../audit-log` lists changes to members, roles, keys, webhooks and files, by people and by keys |

`src/limits.js` says how many keys, webhooks and members an owner can have, and how much space for files. `limitsOf(owner)` is asked each time, so it can look up what the owner pays for.

## Data of an organization

This example adds projects. They belong to an organization, and each project also has files, keys and webhooks of its own. First the table, with the next free number in `migrations`:

```sql title="migrations/010_projects.sql"
CREATE TABLE projects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
    name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_of_organization ON projects (organization_id, created_at DESC);

-- What belongs to a project goes away with it.
CREATE TRIGGER delete_owned AFTER DELETE ON projects FOR EACH ROW EXECUTE FUNCTION delete_owned('project');
```

Every query has the organization, so nobody reaches the projects of another one:

```javascript title="src/modules/projects/projects.store.js"
'use strict';

const { table } = require('rapidfy-js');

const projects = table('projects', { camelCase: true });

/** Returns { rows, total, page, limit }. */
const list = (organizationId, { page, limit }) => projects.paginate({ where: { organizationId }, orderBy: { createdAt: 'desc' }, page, limit });

const create = (organizationId, { name }, tx) => tx.table(projects).insert({ organizationId, name });

/** Returns how many were deleted: 1 or 0. */
const remove = (organizationId, id, tx) => tx.table(projects).delete({ organizationId, id });

/** For the guard, which checks the organization itself. */
const find = (id) => projects.first({ id });

module.exports = { list, create, remove, find };
```

`access.organization('projects')` lets members in whose role has `projects:read` or `projects:write`, and keys with this scope:

```javascript title="src/modules/projects/projects.routes.js"
'use strict';

const rapidfyJs = require('rapidfy-js');
const audit = require('../audit-log/audit-log.store');
const store = require('./projects.store');

function projectRoutes({ access, webhooks }) {
    const router = rapidfyJs.Router({ prefix: '/organizations/:organizationId/projects', tags: ['Projects'] });
    router.use(access.organization('projects'));

    router.get('/', {
        summary: 'List the projects',
        schema: { query: { page: 'integer|between:1,10000', limit: 'integer|between:1,100' } },
    }, async (req, res) => {
        const { page = 1, limit = 20 } = req.valid.query;
        const { rows, total } = await store.list(req.owner.id, { page, limit });
        res.json({ data: rows, page, limit, total });
    });

    router.post('/', {
        summary: 'Add a project',
        schema: { body: { name: 'required|string|max:200' } },
        responses: { 201: 'The new project' },
    }, async (req, res) => {
        // The project, the entry in the log and the event are saved together, or not at all.
        const data = await audit.record(req, 'project.created', async (tx) => {
            const project = await store.create(req.owner.id, req.valid.body, tx);
            await webhooks.emit(req.owner, 'project.created', project, { tx });
            return project;
        }, ({ id, name }) => ({ targetId: id, details: { name } }));
        res.status(201).json({ data });
    });

    router.delete('/:id', {
        summary: 'Delete a project with everything it has',
        schema: { params: { id: 'required|uuid' } },
        responses: { 204: 'Deleted', 404: 'There is no such project' },
    }, async (req, res) => {
        const { id } = req.valid.params;
        const removed = await audit.record(req, 'project.deleted', (tx) => store.remove(req.owner.id, id, tx), () => ({ targetId: id }));
        if (!removed) throw new rapidfyJs.HttpError(404, 'Project not found');
        res.sendStatus(204);
    });

    return router;
}

module.exports = { projectRoutes };
```

## An owner of your own

The type of an owner is only a name, so a project can have everything that an organization has. `access.custom()` needs a function that says whose data a request is about, and throws an error for people who have no business there:

```javascript title="src/modules/projects/project-access.js"
'use strict';

const { HttpError } = require('rapidfy-js');
const organizations = require('../organizations/organizations.store');
const store = require('./projects.store');

/** For routes below /projects/:projectId: the members of its organization, each with what their role allows, and keys of the project. */
const projectAccess = (access) => (name) => access.custom(name, async (req) => {
    const { error, validated } = req.validate('params', { projectId: 'required|uuid' });
    const project = error ? undefined : await store.find(validated.projectId);
    const organization = project && (req.actor.type === 'user'
        ? await organizations.findOfMember(project.organizationId, req.user.sub)
        : await organizations.find(project.organizationId)); // Not if it was deleted.
    if (!organization) throw new HttpError(404, 'Project not found');
    if (req.actor.type === 'user') req.permissions = organization.permissions;
    return { type: 'project', id: project.id };
});

module.exports = { projectAccess };
```

`access.custom()` does the rest: it checks the login or the key, sets `req.owner`, checks the permission, and refuses a key of any other owner. If you do not set `req.permissions`, everybody whom your function lets in may do everything.

Add these lines to the lists:

```javascript
// src/permissions.js, in SCOPES
    'projects:read', 'projects:write',
// src/modules/webhooks/webhooks.sender.js, in EVENTS
    'project.created',
// src/owner.js, in OWNER_TYPES
    'project',
// src/limits.js, in LIMITS
    project: { apiKeys: 5, webhooks: 5, fileBytes: 1 * GB },
```

Then add the module to `src/app.js`, next to the others:

```javascript
const { projectAccess } = require('./modules/projects/project-access');
const { projectRoutes } = require('./modules/projects/projects.routes');

app.use('/api', projectRoutes({ access, webhooks }));
addOwned('/projects/:projectId', projectAccess(access));
```

`addOwned()` is there already. It adds the routes for files, keys, webhooks and the audit log of a project.

Owners and admins may do everything with projects at once. Members cannot see them yet: add `'projects:read'` to `member` in `ROLES`, or give people a role of the organization, as this test does. Run it with `npm test`:

```javascript title="tests/projects.test.js"
'use strict';

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { startApp } = require('./helpers');

let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

const status = async (...args) => (await app.call(...args)).status;
const data = async (...args) => (await app.call(...args)).body.data;

function picture() {
    const form = new FormData();
    form.append('file', new Blob(['A picture'], { type: 'image/png' }), 'a.png');
    return form;
}

test('a project belongs to an organization, and has files and keys of its own', async () => {
    const [owner, guest, outsider] = [await app.registerConfirmed(), await app.registerConfirmed(), await app.registerConfirmed()];
    const { token } = owner;
    const organization = `/api/organizations/${(await data('POST', '/api/organizations', { token, body: { name: 'Studio' } })).id}`;

    // A role that only sees projects.
    await app.call('PUT', `${organization}/roles/viewer`, { token, body: { permissions: ['projects:read', 'files:read'] } });
    const invitation = await data('POST', `${organization}/invitations`, { token, body: { email: guest.email, role: 'viewer' } });
    assert.equal(await status('POST', `/api/invitations/${invitation.id}/accept`, { token: guest.token }), 200);

    const webhook = await data('POST', `${organization}/webhooks`, { token, body: { url: 'http://127.0.0.1:9/hook', events: ['project.created'] } });
    const [one, two] = [await data('POST', `${organization}/projects`, { token, body: { name: 'One' } }), await data('POST', `${organization}/projects`, { token, body: { name: 'Two' } })];
    assert.equal((await data('GET', `${organization}/webhooks/${webhook.id}/deliveries`, { token })).length, 2);
    assert.equal((await data('GET', `${organization}/projects`, { token: guest.token })).length, 2);
    assert.equal(await status('POST', `${organization}/projects`, { token: guest.token, body: { name: 'Three' } }), 403);
    assert.equal(await status('GET', `${organization}/projects`, { token: outsider.token }), 404);

    // What belongs to a project.
    const project = `/api/projects/${one.id}`;
    const { key } = await data('POST', `${project}/api-keys`, { token, body: { name: 'Camera', scopes: ['files:read', 'files:write'] } });
    assert.equal(await status('POST', `${project}/files`, { key, body: picture() }), 201);
    assert.equal((await data('GET', `${project}/files`, { token: guest.token })).length, 1);
    assert.equal(await status('POST', `${project}/files`, { token: guest.token, body: picture() }), 403);
    assert.equal(await status('GET', `${project}/files`, { token: outsider.token }), 404);
    assert.equal(await status('GET', `/api/projects/${two.id}/files`, { key }), 403);
    assert.equal(await status('GET', `${organization}/files`, { key }), 404);

    assert.equal(await status('DELETE', `${organization}/projects/${one.id}`, { token }), 204);
    assert.equal(await status('GET', `${project}/files`, { key }), 401); // The key went with the project.
});
```

[`examples/marketplace`](../examples/marketplace) goes further: a marketplace where each shop is an organization, with a cart across shops, orders, stock and payments.

## Keep it small

* If nobody works together in your application, delete `src/modules/organizations`, `tests/organizations.test.js`, and the lines about organizations in `app.js`, `access.js`, `webhooks.emails.js` and `files.store.js`. They do no harm if they stay.
* `npx rapidfy-js add` creates modules for users. To give one to organizations, replace `user_id` with `organization_id` in the migration and the queries, and use `access.organization()` as above.

What is not there: web pages for all of this, login with the directory of a company (SAML, SCIM), teams within teams, payments for plans, and moving files or keys from one owner to another. The audit log is never emptied, so add a [job](background-jobs.md) if you want to keep it for a limited time.

---

[All guides](README.md)
