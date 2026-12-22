import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { startTestServer, addUser } from './helpers.js';
import { createApp } from '../server/app.js';
import { digestWindow } from '../server/lib/digest.js';

// Helper to start and close test server

async function setup(ctx) {
  const t = await startTestServer();
  ctx.after(() => t.close());
  return t;
}

// Helper to insert test leads

function addLead(db, id, createdAt, team = 'sales') {
  db.prepare(`
    INSERT INTO leads (id, name, email, message, team, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    id,
    'Test User',
    `test${id}@mail.example`,
    'Hello',
    team,
    createdAt ?? '2026-12-22T01:00:00.000Z'
  );
}

// Existing Test 1 - Health check

test('health check responds', async (ctx) => {
  const t = await setup(ctx);

  const res = await t.request('/api/health');

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
});

// Existing Test 2 - Create a lead

test('enquiry form creates a lead', async (ctx) => {
  const t = await setup(ctx);

  const res = await t.request('/api/leads', {
    method: 'POST',
    body: {
      name: 'Test Person',
      email: 'test@mail.example',
      message: 'Hello'
    }
  });

  assert.equal(res.status, 201);

  const result = t.db.prepare(
    'SELECT COUNT(*) AS n FROM leads'
  ).get();

  assert.equal(result.n, 1);
});

// Existing Test 3 - Missing email validation

test('enquiry form rejects a missing email', async (ctx) => {
  const t = await setup(ctx);

  const res = await t.request('/api/leads', {
    method: 'POST',
    body: {
      name: 'A',
      message: 'Hi'
    }
  });

  assert.equal(res.status, 400);
});

// Existing Test 4 - Admin access

test('admin can list leads', async (ctx) => {
  const t = await setup(ctx);

  addUser(t.db, {
    id: 1,
    role: 'admin',
    team: 'sales'
  });

  await t.request('/api/leads', {
    method: 'POST',
    body: {
      name: 'A',
      email: 'a@mail.example',
      message: 'Hi'
    }
  });

  const res = await t.request('/api/leads', {
    userId: 1
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
});

// Bug 1 - Incorrect IST daily digest

test('daily digest follows IST day boundaries', (ctx) => {
  const previousTZ = process.env.TZ;

  process.env.TZ = 'UTC';

  ctx.after(() => {
    if (previousTZ === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = previousTZ;
    }
  });

  const result = digestWindow(
    new Date('2026-12-22T03:30:00.000Z')
  );

  assert.equal(result.ymd, '2026-12-21');

  assert.equal(
    result.start.toISOString(),
    '2026-12-20T18:30:00.000Z'
  );

  assert.equal(
    result.end.toISOString(),
    '2026-12-21T18:29:59.999Z'
  );
});

// Bug 2 - Lead count resets after server restart

test('lead count remains correct after server restart', async (ctx) => {
  const t = await setup(ctx);

  // Yesterday
  addLead(t.db, 1, '2026-12-21T18:29:59.999Z');

  // Today
  addLead(t.db, 2, '2026-12-21T18:30:00.000Z');
  addLead(t.db, 3, '2026-12-22T01:00:00.000Z');

  // Create a new app using the same database
  const app = createApp({
    db: t.db,
    clock: () => new Date('2026-12-22T03:30:00.000Z')
  });

  const server = app.listen(0, '127.0.0.1');

  try {
    await once(server, 'listening');

    const port = server.address().port;

    const res = await fetch(
      `http://127.0.0.1:${port}/api/stats`
    );

    const data = await res.json();

    assert.equal(res.status, 200);
    assert.equal(data.leadsToday, 2);

  } finally {
    server.close();
  }
});

// Bug 3 - Slow leads list due to N+1 queries

test('leads list avoids unnecessary database queries', async (ctx) => {
  const t = await setup(ctx);

  addUser(t.db, {
    id: 1,
    role: 'admin',
    team: 'sales'
  });

  // Insert 300 leads
  for (let i = 1; i <= 300; i++) {
    addLead(t.db, i);
  }

  // Count SQL statement preparations
  const spy = ctx.mock.method(t.db, 'prepare');

  const res = await t.request('/api/leads', {
    userId: 1
  });

  const queryCount = spy.mock.callCount();

  assert.equal(res.status, 200);
  assert.equal(res.body.length, 300);

  assert.ok(
    queryCount <= 5,
    `Too many queries: ${queryCount}`
  );
});

// Bug 4 - Manager accessing other teams' leads

test('sales manager can only access sales leads', async (ctx) => {
  const t = await setup(ctx);

  addUser(t.db, {
    id: 1,
    role: 'manager',
    team: 'sales'
  });

  addLead(t.db, 1, undefined, 'sales');
  addLead(t.db, 2, undefined, 'accounts');

  const res = await t.request('/api/leads', {
    userId: 1
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0].team, 'sales');
  assert.equal(res.body[0].id, 1);
});

// Bug 5 - Missing notes after database migration

test('migration preserves existing note content', (ctx) => {
  const db = new DatabaseSync(':memory:');

  ctx.after(() => db.close());

  const migrationDir = [
    '../server/migrations/',
    '../migrations/',
    '../db/migrations/',
    '../server/db/migrations/'
  ]
    .map(path => new URL(path, import.meta.url))
    .find(path => existsSync(path));

  assert.ok(migrationDir, 'Migration folder not found');

  const files = readdirSync(migrationDir)
    .filter(file => file.endsWith('.sql'))
    .sort();

  let oldNoteInserted = false;

  for (const file of files) {
    const sql = readFileSync(
      new URL(file, migrationDir),
      'utf8'
    );

    // Insert old note before content column is added
    if (/ALTER\s+TABLE\s+notes\s+ADD\s+(?:COLUMN\s+)?content\b/i.test(sql)) {

      addUser(db, {
        id: 1,
        role: 'admin',
        team: 'sales'
      });

      addLead(db, 1);

      db.prepare(`
        INSERT INTO notes (lead_id, author_id, body)
        VALUES (?, ?, ?)
      `).run(1, 1, 'Call customer tomorrow');

      oldNoteInserted = true;
    }

    // Execute migration
    db.exec(sql);
  }

  assert.equal(oldNoteInserted, true);

  const note = db.prepare(
    'SELECT content FROM notes WHERE lead_id = ?'
  ).get(1);

  assert.equal(note.content, 'Call customer tomorrow');
});

// Bug 6 - Duplicate lead submissions

test('duplicate submissions create only one lead', async (ctx) => {
  const t = await setup(ctx);

  const body = {
    name: 'Test Person',
    email: 'test@mail.example',
    message: 'Hello',
    team: 'sales',
    submission_id: 'abc123'
  };

  // Send two requests simultaneously
  const [first, second] = await Promise.all([
    t.request('/api/leads', {
      method: 'POST',
      body
    }),

    t.request('/api/leads', {
      method: 'POST',
      body
    })
  ]);

  const result = t.db.prepare(
    'SELECT COUNT(*) AS count FROM leads'
  ).get();

  assert.equal(result.count, 1);

  assert.deepEqual(
    [first.status, second.status].sort(),
    [200, 201]
  );

  assert.equal(first.body.id, second.body.id);
});