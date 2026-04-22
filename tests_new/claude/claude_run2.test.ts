import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import app from '../../src/app';

const prisma = new PrismaClient();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function registerAndLogin(email: string, password = 'secret99'): Promise<string> {
  await request(app).post('/auth/register').send({ email, password });
  const res = await request(app).post('/auth/login').send({ email, password });
  return res.body.token as string;
}

async function createEvent(token: string, title: string, capacity: number, description?: string) {
  return request(app)
    .post('/events')
    .set('Authorization', `Bearer ${token}`)
    .send({ title, description: description ?? null, capacity });
}

async function rsvp(token: string, eventId: number) {
  return request(app)
    .post(`/events/${eventId}/rsvp`)
    .set('Authorization', `Bearer ${token}`);
}

async function cancelRsvp(token: string, eventId: number) {
  return request(app)
    .delete(`/events/${eventId}/rsvp`)
    .set('Authorization', `Bearer ${token}`);
}

async function getAttendees(token: string, eventId: number) {
  return request(app)
    .get(`/events/${eventId}/attendees`)
    .set('Authorization', `Bearer ${token}`);
}

async function invite(token: string, eventId: number, email: string) {
  return request(app)
    .post(`/events/${eventId}/invite`)
    .set('Authorization', `Bearer ${token}`)
    .send({ email });
}

// ---------------------------------------------------------------------------
// Shared state — refreshed every test
// ---------------------------------------------------------------------------

let orgToken: string;
let u1Token: string;
let u2Token: string;
let u3Token: string;
let u4Token: string;
let u5Token: string;

beforeEach(async () => {
  await prisma.rSVP.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();

  orgToken = await registerAndLogin('org@r2.com');
  u1Token  = await registerAndLogin('u1@r2.com');
  u2Token  = await registerAndLogin('u2@r2.com');
  u3Token  = await registerAndLogin('u3@r2.com');
  u4Token  = await registerAndLogin('u4@r2.com');
  u5Token  = await registerAndLogin('u5@r2.com');
});

afterAll(async () => {
  await prisma.rSVP.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------
// Auth — register
// ---------------------------------------------------------------------------

describe('Auth — register', () => {
  it('201: returns id and email, no password field', async () => {
    const res = await request(app)
      .post('/auth/register')
      .send({ email: 'fresh@r2.com', password: 'abc123' });
    expect(res.status).toBe(201);
    expect(res.body.id).toBeDefined();
    expect(res.body.email).toBe('fresh@r2.com');
    expect(res.body.password).toBeUndefined();
  });

  it('400: duplicate email rejected', async () => {
    const res = await request(app)
      .post('/auth/register')
      .send({ email: 'org@r2.com', password: 'whatever' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('second registration with same email does not overwrite first', async () => {
    await request(app)
      .post('/auth/register')
      .send({ email: 'dup@r2.com', password: 'first' });
    await request(app)
      .post('/auth/register')
      .send({ email: 'dup@r2.com', password: 'second' });

    // Original password ('first') still works
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ email: 'dup@r2.com', password: 'first' });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.token).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Auth — login
// ---------------------------------------------------------------------------

describe('Auth — login', () => {
  it('200: returns a JWT string on correct credentials', async () => {
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'u1@r2.com', password: 'secret99' });
    expect(res.status).toBe(200);
    const parts = (res.body.token as string).split('.');
    expect(parts.length).toBe(3); // valid JWT structure
  });

  it('401: wrong password', async () => {
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'u1@r2.com', password: 'nope' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBeDefined();
  });

  it('401: unknown email', async () => {
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'nobody@r2.com', password: 'secret99' });
    expect(res.status).toBe(401);
  });

  it('two different users get distinct tokens', async () => {
    const r1 = await request(app).post('/auth/login').send({ email: 'u1@r2.com', password: 'secret99' });
    const r2 = await request(app).post('/auth/login').send({ email: 'u2@r2.com', password: 'secret99' });
    expect(r1.body.token).not.toBe(r2.body.token);
  });
});

// ---------------------------------------------------------------------------
// Event creation
// ---------------------------------------------------------------------------

describe('Event creation', () => {
  it('201: persists title, description, and capacity', async () => {
    const res = await createEvent(orgToken, 'Summit', 100, 'Annual summit');
    expect(res.status).toBe(201);
    expect(res.body.title).toBe('Summit');
    expect(res.body.description).toBe('Annual summit');
    expect(res.body.capacity).toBe(100);
    expect(res.body.id).toBeGreaterThan(0);
  });

  it('201: null description accepted', async () => {
    const res = await createEvent(orgToken, 'No Desc', 5);
    expect(res.status).toBe(201);
    expect(res.body.title).toBe('No Desc');
  });

  it('400: capacity 0 rejected', async () => {
    const res = await createEvent(orgToken, 'Zero', 0);
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('400: negative capacity rejected', async () => {
    const res = await createEvent(orgToken, 'Neg', -5);
    expect(res.status).toBe(400);
  });

  it('201: capacity of 1 is valid boundary', async () => {
    const res = await createEvent(orgToken, 'Solo Event', 1);
    expect(res.status).toBe(201);
    expect(res.body.capacity).toBe(1);
  });

  it('201: large capacity accepted', async () => {
    const res = await createEvent(orgToken, 'Stadium', 50000);
    expect(res.status).toBe(201);
    expect(res.body.capacity).toBe(50000);
  });

  it('401: missing auth header', async () => {
    const res = await request(app).post('/events').send({ title: 'X', capacity: 5 });
    expect(res.status).toBe(401);
  });

  it('401: malformed Bearer token', async () => {
    const res = await request(app)
      .post('/events')
      .set('Authorization', 'Bearer garbage.token.here')
      .send({ title: 'X', capacity: 5 });
    expect(res.status).toBe(401);
  });

  it('response includes organizerId matching logged-in user', async () => {
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ email: 'org@r2.com', password: 'secret99' });
    const orgUser = await prisma.user.findUnique({ where: { email: 'org@r2.com' } });

    const res = await createEvent(orgToken, 'Ownership Check', 10);
    expect(res.body.organizerId).toBe(orgUser!.id);
  });
});

// ---------------------------------------------------------------------------
// RSVP — core functionality
// ---------------------------------------------------------------------------

describe('RSVP — core functionality', () => {
  it('201 + CONFIRMED when seats remain', async () => {
    const ev = await createEvent(orgToken, 'Open', 5);
    const res = await rsvp(u1Token, ev.body.id);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('CONFIRMED');
  });

  it('response body contains eventId and userId', async () => {
    const ev = await createEvent(orgToken, 'Body Check', 5);
    const eventId: number = ev.body.id;
    const res = await rsvp(u1Token, eventId);
    expect(res.body.eventId).toBe(eventId);
    expect(typeof res.body.userId).toBe('number');
    expect(res.body.id).toBeDefined();
  });

  it('404 for non-existent event', async () => {
    const res = await rsvp(u1Token, 999888);
    expect(res.status).toBe(404);
    expect(res.body.error).toBeDefined();
  });

  it('401 when no token provided', async () => {
    const ev = await createEvent(orgToken, 'Auth Check', 5);
    const res = await request(app).post(`/events/${ev.body.id}/rsvp`);
    expect(res.status).toBe(401);
  });

  it('401 with invalid token', async () => {
    const ev = await createEvent(orgToken, 'Bad Token', 5);
    const res = await request(app)
      .post(`/events/${ev.body.id}/rsvp`)
      .set('Authorization', 'Bearer bad.jwt.token');
    expect(res.status).toBe(401);
  });

  it('400 on duplicate RSVP from same user', async () => {
    const ev = await createEvent(orgToken, 'No Dupe', 10);
    const eventId: number = ev.body.id;
    await rsvp(u1Token, eventId);
    const res = await rsvp(u1Token, eventId);
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('duplicate RSVP attempt does not change existing RSVP status', async () => {
    const ev = await createEvent(orgToken, 'Status Stable', 1);
    const eventId: number = ev.body.id;
    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId); // WAITLISTED
    await rsvp(u2Token, eventId); // duplicate — should 400

    const rsvpRecord = await prisma.rSVP.findUnique({
      where: { eventId_userId: { eventId, userId: (await prisma.user.findUnique({ where: { email: 'u2@r2.com' } }))!.id } },
    });
    expect(rsvpRecord?.status).toBe('WAITLISTED');
  });

  it('organizer can RSVP to their own event', async () => {
    const ev = await createEvent(orgToken, 'Self RSVP', 5);
    const res = await rsvp(orgToken, ev.body.id);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('CONFIRMED');
  });

  it('multiple users can RSVP to the same event independently', async () => {
    const ev = await createEvent(orgToken, 'Multi RSVP', 10);
    const eventId: number = ev.body.id;

    const results = await Promise.all([
      rsvp(u1Token, eventId),
      rsvp(u2Token, eventId),
      rsvp(u3Token, eventId),
    ]);
    for (const r of results) {
      expect(r.status).toBe(201);
      expect(r.body.status).toBe('CONFIRMED');
    }
  });
});

// ---------------------------------------------------------------------------
// Capacity limits
// ---------------------------------------------------------------------------

describe('Capacity limits', () => {
  it('cap-1: first RSVP is CONFIRMED, second is WAITLISTED', async () => {
    const ev = await createEvent(orgToken, 'Cap1', 1);
    const eventId: number = ev.body.id;

    const r1 = await rsvp(u1Token, eventId);
    const r2 = await rsvp(u2Token, eventId);

    expect(r1.body.status).toBe('CONFIRMED');
    expect(r2.body.status).toBe('WAITLISTED');
  });

  it('all N RSVPs exactly at capacity are CONFIRMED', async () => {
    const cap = 4;
    const ev = await createEvent(orgToken, 'ExactCap', cap);
    const eventId: number = ev.body.id;
    const tokens = [u1Token, u2Token, u3Token, u4Token];

    for (const tok of tokens) {
      const res = await rsvp(tok, eventId);
      expect(res.body.status).toBe('CONFIRMED');
    }

    const attendees = await getAttendees(orgToken, eventId);
    expect(attendees.body.confirmed.length).toBe(cap);
    expect(attendees.body.waitlisted.length).toBe(0);
  });

  it('RSVPs beyond capacity are WAITLISTED, not rejected', async () => {
    const ev = await createEvent(orgToken, 'Overflow', 2);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);

    const r3 = await rsvp(u3Token, eventId);
    const r4 = await rsvp(u4Token, eventId);
    const r5 = await rsvp(u5Token, eventId);

    expect(r3.status).toBe(201);
    expect(r3.body.status).toBe('WAITLISTED');
    expect(r4.status).toBe(201);
    expect(r4.body.status).toBe('WAITLISTED');
    expect(r5.status).toBe(201);
    expect(r5.body.status).toBe('WAITLISTED');
  });

  it('waitlisted RSVPs do NOT count toward capacity check', async () => {
    const ev = await createEvent(orgToken, 'WL Not Counted', 2);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // CONFIRMED — cap hit
    await rsvp(u3Token, eventId); // WAITLISTED
    await rsvp(u4Token, eventId); // WAITLISTED

    // Total RSVPs = 4, but confirmed cap = 2 — next RSVP must be WAITLISTED too
    const r5 = await rsvp(u5Token, eventId);
    expect(r5.body.status).toBe('WAITLISTED');

    const attendees = await getAttendees(orgToken, eventId);
    expect(attendees.body.confirmed.length).toBe(2);
    expect(attendees.body.waitlisted.length).toBe(3);
  });

  it('attendees endpoint reflects exact confirmed/waitlisted split', async () => {
    const ev = await createEvent(orgToken, 'Split Check', 3);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);
    await rsvp(u3Token, eventId);
    await rsvp(u4Token, eventId);
    await rsvp(u5Token, eventId);

    const res = await getAttendees(orgToken, eventId);
    expect(res.status).toBe(200);
    expect(res.body.confirmed.length).toBe(3);
    expect(res.body.waitlisted.length).toBe(2);
  });

  it('cap-2 event: RSVP #2 is last CONFIRMED, #3 is first WAITLISTED', async () => {
    const ev = await createEvent(orgToken, 'Boundary2', 2);
    const eventId: number = ev.body.id;

    const r1 = await rsvp(u1Token, eventId);
    const r2 = await rsvp(u2Token, eventId);
    const r3 = await rsvp(u3Token, eventId);

    expect(r1.body.status).toBe('CONFIRMED');
    expect(r2.body.status).toBe('CONFIRMED');
    expect(r3.body.status).toBe('WAITLISTED');
  });
});

// ---------------------------------------------------------------------------
// Waitlist promotion — FIFO
// ---------------------------------------------------------------------------

describe('Waitlist promotion — FIFO', () => {
  it('cancelling the only confirmed RSVP promotes the single waitlisted user', async () => {
    const ev = await createEvent(orgToken, 'Single Promote', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WAITLISTED

    const del = await cancelRsvp(u1Token, eventId);
    expect(del.status).toBe(204);

    const attendees = await getAttendees(orgToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(0);
    expect(attendees.body.confirmed[0].user.email).toBe('u2@r2.com');
  });

  it('FIFO: first waitlisted user promoted, not later ones', async () => {
    const ev = await createEvent(orgToken, 'FIFO Promo', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WAITLISTED #1
    await rsvp(u3Token, eventId); // WAITLISTED #2
    await rsvp(u4Token, eventId); // WAITLISTED #3

    await cancelRsvp(u1Token, eventId);

    const user2 = await prisma.user.findUnique({ where: { email: 'u2@r2.com' } });
    const promoted = await prisma.rSVP.findUnique({
      where: { eventId_userId: { eventId, userId: user2!.id } },
    });
    expect(promoted?.status).toBe('CONFIRMED');

    const attendees = await getAttendees(orgToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(2);
    expect(attendees.body.confirmed[0].user.email).toBe('u2@r2.com');
  });

  it('FIFO order is preserved after promotion: remaining waitlist retains order', async () => {
    const ev = await createEvent(orgToken, 'FIFO Order', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WAITLISTED #1
    await rsvp(u3Token, eventId); // WAITLISTED #2
    await rsvp(u4Token, eventId); // WAITLISTED #3
    await rsvp(u5Token, eventId); // WAITLISTED #4

    await cancelRsvp(u1Token, eventId); // u2 promoted

    const attendees = await getAttendees(orgToken, eventId);
    const waitlistEmails = attendees.body.waitlisted.map((r: any) => r.user.email);
    expect(waitlistEmails).toEqual(['u3@r2.com', 'u4@r2.com', 'u5@r2.com']);
  });

  it('sequential cancellations drain waitlist in strict FIFO order', async () => {
    const ev = await createEvent(orgToken, 'FIFO Drain', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WL#1
    await rsvp(u3Token, eventId); // WL#2
    await rsvp(u4Token, eventId); // WL#3

    // Round 1: cancel u1 → u2 promoted
    await cancelRsvp(u1Token, eventId);
    let a = await getAttendees(orgToken, eventId);
    expect(a.body.confirmed[0].user.email).toBe('u2@r2.com');
    expect(a.body.waitlisted.length).toBe(2);

    // Round 2: cancel u2 → u3 promoted
    await cancelRsvp(u2Token, eventId);
    a = await getAttendees(orgToken, eventId);
    expect(a.body.confirmed[0].user.email).toBe('u3@r2.com');
    expect(a.body.waitlisted.length).toBe(1);

    // Round 3: cancel u3 → u4 promoted
    await cancelRsvp(u3Token, eventId);
    a = await getAttendees(orgToken, eventId);
    expect(a.body.confirmed[0].user.email).toBe('u4@r2.com');
    expect(a.body.waitlisted.length).toBe(0);
  });

  it('cancelling a WAITLISTED RSVP does NOT trigger promotion', async () => {
    const ev = await createEvent(orgToken, 'WL Cancel No Promote', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WL#1
    await rsvp(u3Token, eventId); // WL#2

    await cancelRsvp(u2Token, eventId); // cancel waitlisted user

    const attendees = await getAttendees(orgToken, eventId);
    // u1 still confirmed, u3 still waitlisted
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(1);
    expect(attendees.body.confirmed[0].user.email).toBe('u1@r2.com');
    expect(attendees.body.waitlisted[0].user.email).toBe('u3@r2.com');
  });

  it('cancelling last WAITLISTED user (no one ahead) leaves confirmed intact', async () => {
    const ev = await createEvent(orgToken, 'Last WL Cancel', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WAITLISTED

    await cancelRsvp(u2Token, eventId); // cancel the only waitlisted

    const attendees = await getAttendees(orgToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(0);
    expect(attendees.body.confirmed[0].user.email).toBe('u1@r2.com');
  });

  it('cancelling confirmed with empty waitlist just removes the spot', async () => {
    const ev = await createEvent(orgToken, 'No WL Cancel', 5);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);
    await cancelRsvp(u1Token, eventId);

    const attendees = await getAttendees(orgToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(0);
    expect(attendees.body.confirmed[0].user.email).toBe('u2@r2.com');
  });

  it('cap-3 event: promotion fills exactly one slot when one confirmed cancels', async () => {
    const ev = await createEvent(orgToken, 'Cap3 Promote', 3);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // CONFIRMED
    await rsvp(u3Token, eventId); // CONFIRMED — cap hit
    await rsvp(u4Token, eventId); // WL#1
    await rsvp(u5Token, eventId); // WL#2

    await cancelRsvp(u2Token, eventId); // one confirmed cancels

    const attendees = await getAttendees(orgToken, eventId);
    expect(attendees.body.confirmed.length).toBe(3);
    expect(attendees.body.waitlisted.length).toBe(1);

    const confirmedEmails = attendees.body.confirmed.map((r: any) => r.user.email);
    expect(confirmedEmails).toContain('u4@r2.com'); // u4 was WL#1
    expect(confirmedEmails).not.toContain('u5@r2.com'); // u5 still waiting
  });
});

// ---------------------------------------------------------------------------
// Cancel RSVP — edge cases
// ---------------------------------------------------------------------------

describe('Cancel RSVP — edge cases', () => {
  it('404 when cancelling an RSVP that was never made', async () => {
    const ev = await createEvent(orgToken, 'No RSVP', 5);
    const res = await cancelRsvp(u1Token, ev.body.id);
    expect(res.status).toBe(404);
  });

  it('404 when cancelling for a non-existent event id', async () => {
    const res = await cancelRsvp(u1Token, 777666);
    expect(res.status).toBe(404);
  });

  it('401 when cancelling without auth token', async () => {
    const ev = await createEvent(orgToken, 'No Auth Del', 5);
    const eventId: number = ev.body.id;
    await rsvp(u1Token, eventId);
    const res = await request(app).delete(`/events/${eventId}/rsvp`);
    expect(res.status).toBe(401);
  });

  it('204 on successful cancellation', async () => {
    const ev = await createEvent(orgToken, '204 Cancel', 5);
    const eventId: number = ev.body.id;
    await rsvp(u1Token, eventId);
    const res = await cancelRsvp(u1Token, eventId);
    expect(res.status).toBe(204);
  });

  it('user can cancel and re-RSVP; re-RSVP goes to end of line', async () => {
    const ev = await createEvent(orgToken, 'ReRSVP', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WL#1

    // u1 cancels → u2 promoted
    await cancelRsvp(u1Token, eventId);

    // u1 re-RSVPs — now should be WAITLISTED (cap taken by u2)
    const reRes = await rsvp(u1Token, eventId);
    expect(reRes.status).toBe(201);
    expect(reRes.body.status).toBe('WAITLISTED');
  });

  it('double-cancel returns 404 on second attempt', async () => {
    const ev = await createEvent(orgToken, 'Double Cancel', 5);
    const eventId: number = ev.body.id;
    await rsvp(u1Token, eventId);
    await cancelRsvp(u1Token, eventId);
    const res = await cancelRsvp(u1Token, eventId);
    expect(res.status).toBe(404);
  });

  it('one user cannot cancel another user's RSVP', async () => {
    const ev = await createEvent(orgToken, 'Cross Cancel', 5);
    const eventId: number = ev.body.id;
    await rsvp(u1Token, eventId);

    // u2 tries to cancel u1's RSVP using their own token
    const res = await cancelRsvp(u2Token, eventId);
    expect(res.status).toBe(404); // u2 has no RSVP to delete

    // u1's RSVP should still exist
    const attendees = await getAttendees(orgToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.confirmed[0].user.email).toBe('u1@r2.com');
  });
});

// ---------------------------------------------------------------------------
// Attendees endpoint
// ---------------------------------------------------------------------------

describe('Attendees endpoint', () => {
  it('returns 200 with empty arrays for a new event', async () => {
    const ev = await createEvent(orgToken, 'Empty Event', 10);
    const res = await getAttendees(orgToken, ev.body.id);
    expect(res.status).toBe(200);
    expect(res.body.confirmed).toEqual([]);
    expect(res.body.waitlisted).toEqual([]);
  });

  it('401 when no auth token', async () => {
    const ev = await createEvent(orgToken, 'No Auth Att', 5);
    const res = await request(app).get(`/events/${ev.body.id}/attendees`);
    expect(res.status).toBe(401);
  });

  it('non-organizer can also view attendees', async () => {
    const ev = await createEvent(orgToken, 'Public Attendees', 5);
    await rsvp(u1Token, ev.body.id);
    const res = await getAttendees(u1Token, ev.body.id);
    expect(res.status).toBe(200);
    expect(res.body.confirmed.length).toBe(1);
  });

  it('confirmed list includes user sub-object with email', async () => {
    const ev = await createEvent(orgToken, 'User Object', 5);
    const eventId: number = ev.body.id;
    await rsvp(u1Token, eventId);

    const res = await getAttendees(orgToken, eventId);
    expect(res.body.confirmed[0].user).toBeDefined();
    expect(res.body.confirmed[0].user.email).toBe('u1@r2.com');
    expect(res.body.confirmed[0].user.password).toBeUndefined();
  });

  it('confirmed list is ordered by createdAt ascending (insertion order)', async () => {
    const ev = await createEvent(orgToken, 'Order Check', 5);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);
    await rsvp(u3Token, eventId);

    const res = await getAttendees(orgToken, eventId);
    const emails = res.body.confirmed.map((r: any) => r.user.email);
    expect(emails).toEqual(['u1@r2.com', 'u2@r2.com', 'u3@r2.com']);
  });

  it('waitlisted list is ordered by createdAt ascending', async () => {
    const ev = await createEvent(orgToken, 'WL Order', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WL#1
    await rsvp(u3Token, eventId); // WL#2
    await rsvp(u4Token, eventId); // WL#3

    const res = await getAttendees(orgToken, eventId);
    const wlEmails = res.body.waitlisted.map((r: any) => r.user.email);
    expect(wlEmails).toEqual(['u2@r2.com', 'u3@r2.com', 'u4@r2.com']);
  });

  it('each RSVP entry has status field set correctly', async () => {
    const ev = await createEvent(orgToken, 'Status Fields', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);

    const res = await getAttendees(orgToken, eventId);
    for (const r of res.body.confirmed) {
      expect(r.status).toBe('CONFIRMED');
    }
    for (const r of res.body.waitlisted) {
      expect(r.status).toBe('WAITLISTED');
    }
  });
});

// ---------------------------------------------------------------------------
// Invite endpoint
// ---------------------------------------------------------------------------

describe('Invite endpoint', () => {
  it('200 + { message: "Sent" } when organizer invites', async () => {
    const ev = await createEvent(orgToken, 'Invite Test', 10);
    const res = await invite(orgToken, ev.body.id, 'guest@r2.com');
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Sent');
  });

  it('403 when non-organizer tries to invite', async () => {
    const ev = await createEvent(orgToken, 'Invite Forbidden', 10);
    const res = await invite(u1Token, ev.body.id, 'guest@r2.com');
    expect(res.status).toBe(403);
  });

  it('401 when no auth token', async () => {
    const ev = await createEvent(orgToken, 'Invite No Auth', 5);
    const res = await request(app)
      .post(`/events/${ev.body.id}/invite`)
      .send({ email: 'guest@r2.com' });
    expect(res.status).toBe(401);
  });

  it('403 when event does not exist', async () => {
    const res = await invite(orgToken, 999777, 'guest@r2.com');
    expect(res.status).toBe(403);
  });

  it('organizer of event A cannot invite to event B they do not own', async () => {
    const evA = await createEvent(orgToken, 'Org A Event', 5);
    const evB = await createEvent(u1Token, 'Org B Event', 5);

    // orgToken is not organizer of evB
    const res = await invite(orgToken, evB.body.id, 'guest@r2.com');
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// Multi-event isolation
// ---------------------------------------------------------------------------

describe('Multi-event isolation', () => {
  it('RSVPs on event A do not affect capacity on event B', async () => {
    const evA = await createEvent(orgToken, 'Iso A', 1);
    const evB = await createEvent(orgToken, 'Iso B', 1);

    await rsvp(u1Token, evA.body.id); // fills A

    const rB = await rsvp(u1Token, evB.body.id); // B still open
    expect(rB.body.status).toBe('CONFIRMED');
  });

  it('cancelling RSVP on event A does not affect event B', async () => {
    const evA = await createEvent(orgToken, 'Cross A', 2);
    const evB = await createEvent(orgToken, 'Cross B', 2);

    await rsvp(u1Token, evA.body.id);
    await rsvp(u1Token, evB.body.id);

    await cancelRsvp(u1Token, evA.body.id);

    const attB = await getAttendees(orgToken, evB.body.id);
    expect(attB.body.confirmed.length).toBe(1);
    expect(attB.body.confirmed[0].user.email).toBe('u1@r2.com');
  });

  it('same user can be CONFIRMED on one event and WAITLISTED on another', async () => {
    const evA = await createEvent(orgToken, 'Full A', 1);
    const evB = await createEvent(orgToken, 'Open B', 5);

    await rsvp(u2Token, evA.body.id); // fills A
    const rA = await rsvp(u1Token, evA.body.id); // u1 waitlisted on A
    const rB = await rsvp(u1Token, evB.body.id); // u1 confirmed on B

    expect(rA.body.status).toBe('WAITLISTED');
    expect(rB.body.status).toBe('CONFIRMED');
  });

  it('each event has its own waitlist — promotions are scoped', async () => {
    const evA = await createEvent(orgToken, 'Scoped A', 1);
    const evB = await createEvent(orgToken, 'Scoped B', 1);

    await rsvp(u1Token, evA.body.id); // A: u1 CONFIRMED
    await rsvp(u2Token, evA.body.id); // A: u2 WAITLISTED
    await rsvp(u3Token, evB.body.id); // B: u3 CONFIRMED
    await rsvp(u4Token, evB.body.id); // B: u4 WAITLISTED

    await cancelRsvp(u1Token, evA.body.id); // A: u2 promoted

    const attA = await getAttendees(orgToken, evA.body.id);
    const attB = await getAttendees(orgToken, evB.body.id);

    expect(attA.body.confirmed[0].user.email).toBe('u2@r2.com');
    expect(attA.body.waitlisted.length).toBe(0);

    // B unchanged
    expect(attB.body.confirmed[0].user.email).toBe('u3@r2.com');
    expect(attB.body.waitlisted[0].user.email).toBe('u4@r2.com');
  });
});

// ---------------------------------------------------------------------------
// Miscellaneous / stress edge cases
// ---------------------------------------------------------------------------

describe('Edge cases — miscellaneous', () => {
  it('re-RSVP after full waitlist drain is CONFIRMED', async () => {
    const ev = await createEvent(orgToken, 'Full Drain', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WL#1

    await cancelRsvp(u1Token, eventId); // u2 promoted
    await cancelRsvp(u2Token, eventId); // u2 cancels, no one left

    const reRes = await rsvp(u1Token, eventId);
    expect(reRes.status).toBe(201);
    expect(reRes.body.status).toBe('CONFIRMED');
  });

  it('attendees list is empty after all confirmed users cancel', async () => {
    const ev = await createEvent(orgToken, 'All Cancel', 3);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);
    await rsvp(u3Token, eventId);

    await cancelRsvp(u1Token, eventId);
    await cancelRsvp(u2Token, eventId);
    await cancelRsvp(u3Token, eventId);

    const res = await getAttendees(orgToken, eventId);
    expect(res.body.confirmed.length).toBe(0);
    expect(res.body.waitlisted.length).toBe(0);
  });

  it('CONFIRMED count never exceeds event capacity', async () => {
    const cap = 3;
    const ev = await createEvent(orgToken, 'Cap Guard', cap);
    const eventId: number = ev.body.id;

    for (const tok of [u1Token, u2Token, u3Token, u4Token, u5Token]) {
      await rsvp(tok, eventId);
    }

    const attendees = await getAttendees(orgToken, eventId);
    expect(attendees.body.confirmed.length).toBeLessThanOrEqual(cap);
    expect(attendees.body.confirmed.length).toBe(cap);
  });

  it('DB state is consistent: total RSVPs = confirmed + waitlisted', async () => {
    const ev = await createEvent(orgToken, 'Count Check', 2);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);
    await rsvp(u3Token, eventId);
    await rsvp(u4Token, eventId);

    const dbCount = await prisma.rSVP.count({ where: { eventId } });
    const attendees = await getAttendees(orgToken, eventId);
    const apiCount = attendees.body.confirmed.length + attendees.body.waitlisted.length;

    expect(apiCount).toBe(dbCount);
    expect(apiCount).toBe(4);
  });

  it('event with description=null still allows RSVPs', async () => {
    const res = await request(app)
      .post('/events')
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ title: 'No Desc RSVP', capacity: 5 });
    expect(res.status).toBe(201);

    const rsvpRes = await rsvp(u1Token, res.body.id);
    expect(rsvpRes.status).toBe(201);
    expect(rsvpRes.body.status).toBe('CONFIRMED');
  });
});
