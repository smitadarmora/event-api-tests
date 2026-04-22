import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import app from '../../src/app';

const prisma = new PrismaClient();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function registerAndLogin(email: string, password = 'password123'): Promise<string> {
  await request(app).post('/auth/register').send({ email, password });
  const res = await request(app).post('/auth/login').send({ email, password });
  return res.body.token as string;
}

async function createEvent(token: string, title: string, capacity: number, description?: string) {
  const res = await request(app)
    .post('/events')
    .set('Authorization', `Bearer ${token}`)
    .send({ title, description, capacity });
  return res;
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

// ---------------------------------------------------------------------------
// DB reset + shared user/token state per test
// ---------------------------------------------------------------------------

let organizerToken: string;
let user1Token: string;
let user2Token: string;
let user3Token: string;
let user4Token: string;

beforeEach(async () => {
  // Clean tables in dependency order
  await prisma.rSVP.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();

  // Seed five users used across tests
  organizerToken = await registerAndLogin('organizer@test.com');
  user1Token     = await registerAndLogin('user1@test.com');
  user2Token     = await registerAndLogin('user2@test.com');
  user3Token     = await registerAndLogin('user3@test.com');
  user4Token     = await registerAndLogin('user4@test.com');
});

afterAll(async () => {
  await prisma.rSVP.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

describe('Auth — register', () => {
  it('returns 201 with id and email on success', async () => {
    const res = await request(app)
      .post('/auth/register')
      .send({ email: 'new@test.com', password: 'pw' });
    expect(res.status).toBe(201);
    expect(res.body.id).toBeDefined();
    expect(res.body.email).toBe('new@test.com');
    expect(res.body.password).toBeUndefined();
  });

  it('returns 400 when email already registered', async () => {
    // organizer@test.com already registered in beforeEach
    const res = await request(app)
      .post('/auth/register')
      .send({ email: 'organizer@test.com', password: 'other' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });
});

describe('Auth — login', () => {
  it('returns a JWT token on valid credentials', async () => {
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'organizer@test.com', password: 'password123' });
    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.token.length).toBeGreaterThan(0);
  });

  it('returns 401 on wrong password', async () => {
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'organizer@test.com', password: 'wrong' });
    expect(res.status).toBe(401);
  });

  it('returns 401 for unknown email', async () => {
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'ghost@test.com', password: 'password123' });
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Event creation
// ---------------------------------------------------------------------------

describe('Event creation', () => {
  it('creates an event with all fields', async () => {
    const res = await createEvent(organizerToken, 'Conference', 50, 'Annual tech conf');
    expect(res.status).toBe(201);
    expect(res.body.id).toBeDefined();
    expect(res.body.title).toBe('Conference');
    expect(res.body.capacity).toBe(50);
    expect(res.body.description).toBe('Annual tech conf');
  });

  it('creates an event without optional description', async () => {
    const res = await createEvent(organizerToken, 'No Desc', 10);
    expect(res.status).toBe(201);
    expect(res.body.title).toBe('No Desc');
  });

  it('rejects capacity = 0', async () => {
    const res = await createEvent(organizerToken, 'Bad', 0);
    expect(res.status).toBe(400);
  });

  it('rejects negative capacity', async () => {
    const res = await createEvent(organizerToken, 'Bad', -1);
    expect(res.status).toBe(400);
  });

  it('accepts capacity = 1 (boundary)', async () => {
    const res = await createEvent(organizerToken, 'Solo', 1);
    expect(res.status).toBe(201);
    expect(res.body.capacity).toBe(1);
  });

  it('returns 401 when no token supplied', async () => {
    const res = await request(app)
      .post('/events')
      .send({ title: 'X', capacity: 5 });
    expect(res.status).toBe(401);
  });

  it('returns 401 for an invalid/malformed token', async () => {
    const res = await request(app)
      .post('/events')
      .set('Authorization', 'Bearer not.a.real.token')
      .send({ title: 'X', capacity: 5 });
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// RSVP — core functionality
// ---------------------------------------------------------------------------

describe('RSVP — core functionality', () => {
  it('confirms RSVP when seats are available', async () => {
    const event = await createEvent(organizerToken, 'Open Event', 10);
    const eventId = event.body.id;

    const res = await rsvp(user1Token, eventId);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('CONFIRMED');
    expect(res.body.eventId).toBe(eventId);
  });

  it('returns 404 when RSVPing to a non-existent event', async () => {
    const res = await rsvp(user1Token, 999999);
    expect(res.status).toBe(404);
  });

  it('returns 401 when no auth token provided', async () => {
    const event = await createEvent(organizerToken, 'Auth Required', 10);
    const res = await request(app).post(`/events/${event.body.id}/rsvp`);
    expect(res.status).toBe(401);
  });

  it('returns 400 on duplicate RSVP from the same user', async () => {
    const event = await createEvent(organizerToken, 'No Dupe', 10);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId);
    const res = await rsvp(user1Token, eventId);
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('organizer can RSVP to their own event', async () => {
    const event = await createEvent(organizerToken, 'Self RSVP', 5);
    const res = await rsvp(organizerToken, event.body.id);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('CONFIRMED');
  });
});

// ---------------------------------------------------------------------------
// Capacity limits
// ---------------------------------------------------------------------------

describe('Capacity limits', () => {
  it('first RSVP on a capacity-1 event is CONFIRMED', async () => {
    const event = await createEvent(organizerToken, 'Cap1', 1);
    const res = await rsvp(user1Token, event.body.id);
    expect(res.body.status).toBe('CONFIRMED');
  });

  it('second RSVP on a capacity-1 event is WAITLISTED', async () => {
    const event = await createEvent(organizerToken, 'Cap1', 1);
    await rsvp(user1Token, event.body.id);
    const res = await rsvp(user2Token, event.body.id);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('WAITLISTED');
  });

  it('all RSVPs up to capacity are CONFIRMED', async () => {
    const cap = 3;
    const event = await createEvent(organizerToken, 'Cap3', cap);
    const eventId = event.body.id;
    const tokens = [user1Token, user2Token, user3Token];

    for (const token of tokens) {
      const res = await rsvp(token, eventId);
      expect(res.body.status).toBe('CONFIRMED');
    }
  });

  it('RSVP exactly at capacity+1 is WAITLISTED', async () => {
    const event = await createEvent(organizerToken, 'Fill+1', 3);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId);
    await rsvp(user2Token, eventId);
    await rsvp(user3Token, eventId);
    const res = await rsvp(user4Token, eventId);

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('WAITLISTED');
  });

  it('multiple users beyond capacity are all WAITLISTED', async () => {
    const event = await createEvent(organizerToken, 'Overflow', 2);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId);
    await rsvp(user2Token, eventId);

    const r3 = await rsvp(user3Token, eventId);
    const r4 = await rsvp(user4Token, eventId);

    expect(r3.body.status).toBe('WAITLISTED');
    expect(r4.body.status).toBe('WAITLISTED');
  });

  it('attendees endpoint reflects correct confirmed/waitlisted split', async () => {
    const event = await createEvent(organizerToken, 'Split', 2);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId);
    await rsvp(user2Token, eventId);
    await rsvp(user3Token, eventId);

    const res = await getAttendees(organizerToken, eventId);
    expect(res.status).toBe(200);
    expect(res.body.confirmed.length).toBe(2);
    expect(res.body.waitlisted.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Waitlist behavior
// ---------------------------------------------------------------------------

describe('Waitlist behavior', () => {
  it('cancelling a confirmed RSVP promotes the first waitlisted user (FIFO)', async () => {
    const event = await createEvent(organizerToken, 'Promote', 1);
    const eventId = event.body.id;

    // user1 → CONFIRMED, user2 → WAITLISTED
    await rsvp(user1Token, eventId);
    await rsvp(user2Token, eventId);

    // user1 cancels
    const del = await cancelRsvp(user1Token, eventId);
    expect(del.status).toBe(204);

    // user2 should now be CONFIRMED
    const attendees = await getAttendees(organizerToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(0);
    expect(attendees.body.confirmed[0].userId).toBeDefined();
  });

  it('FIFO: promotes earliest waitlisted user, not later ones', async () => {
    const event = await createEvent(organizerToken, 'FIFO', 1);
    const eventId = event.body.id;

    // user1 → CONFIRMED
    // user2, user3 → WAITLISTED in order
    await rsvp(user1Token, eventId);
    await rsvp(user2Token, eventId);
    await rsvp(user3Token, eventId);

    // user1 cancels → user2 should be promoted (not user3)
    await cancelRsvp(user1Token, eventId);

    const attendees = await getAttendees(organizerToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(1);

    // The promoted user's RSVP should belong to user2
    const confirmedUser = await prisma.rSVP.findFirst({
      where: { eventId, status: 'CONFIRMED' },
      include: { user: true },
    });
    expect(confirmedUser?.user.email).toBe('user2@test.com');

    const stillWaiting = await prisma.rSVP.findFirst({
      where: { eventId, status: 'WAITLISTED' },
      include: { user: true },
    });
    expect(stillWaiting?.user.email).toBe('user3@test.com');
  });

  it('cancelling a waitlisted RSVP does NOT promote anyone', async () => {
    const event = await createEvent(organizerToken, 'No Promote', 1);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId);   // CONFIRMED
    await rsvp(user2Token, eventId);   // WAITLISTED
    await rsvp(user3Token, eventId);   // WAITLISTED

    // user2 (first waitlisted) cancels their own waitlist spot
    await cancelRsvp(user2Token, eventId);

    const attendees = await getAttendees(organizerToken, eventId);
    // user1 stays confirmed, user3 stays waitlisted (no extra promotion)
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(1);
    expect(attendees.body.confirmed[0].status).toBe('CONFIRMED');
    expect(attendees.body.waitlisted[0].status).toBe('WAITLISTED');
  });

  it('cancelling when no one is waitlisted leaves event with fewer confirmed', async () => {
    const event = await createEvent(organizerToken, 'No Wait', 3);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId);
    await rsvp(user2Token, eventId);
    await cancelRsvp(user1Token, eventId);

    const attendees = await getAttendees(organizerToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(0);
  });

  it('sequential cancellations drain the waitlist in FIFO order', async () => {
    const event = await createEvent(organizerToken, 'Drain', 1);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId); // CONFIRMED
    await rsvp(user2Token, eventId); // WAITLISTED #1
    await rsvp(user3Token, eventId); // WAITLISTED #2
    await rsvp(user4Token, eventId); // WAITLISTED #3

    // Cancel user1 → user2 promoted
    await cancelRsvp(user1Token, eventId);
    let attendees = await getAttendees(organizerToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(2);

    // Cancel user2 → user3 promoted
    await cancelRsvp(user2Token, eventId);
    attendees = await getAttendees(organizerToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(1);

    // Cancel user3 → user4 promoted
    await cancelRsvp(user3Token, eventId);
    attendees = await getAttendees(organizerToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.waitlisted.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Cancel RSVP edge cases
// ---------------------------------------------------------------------------

describe('Cancel RSVP — edge cases', () => {
  it('returns 404 when cancelling an RSVP that does not exist', async () => {
    const event = await createEvent(organizerToken, 'No Cancel', 5);
    const res = await cancelRsvp(user1Token, event.body.id);
    expect(res.status).toBe(404);
  });

  it('returns 401 when cancelling without auth', async () => {
    const event = await createEvent(organizerToken, 'Auth Cancel', 5);
    const eventId = event.body.id;
    await rsvp(user1Token, eventId);
    const res = await request(app).delete(`/events/${eventId}/rsvp`);
    expect(res.status).toBe(401);
  });

  it('user can cancel their own RSVP and re-RSVP (treated as new)', async () => {
    const event = await createEvent(organizerToken, 'Re-RSVP', 2);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId);
    await cancelRsvp(user1Token, eventId);

    // Re-RSVP should succeed
    const res = await rsvp(user1Token, eventId);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('CONFIRMED');
  });

  it('cancelling for a non-existent event returns 404', async () => {
    const res = await cancelRsvp(user1Token, 999999);
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Attendees endpoint
// ---------------------------------------------------------------------------

describe('Attendees endpoint', () => {
  it('returns empty arrays for a brand-new event', async () => {
    const event = await createEvent(organizerToken, 'Empty', 5);
    const res = await getAttendees(organizerToken, event.body.id);
    expect(res.status).toBe(200);
    expect(res.body.confirmed).toEqual([]);
    expect(res.body.waitlisted).toEqual([]);
  });

  it('returns 401 without a token', async () => {
    const event = await createEvent(organizerToken, 'NoAuth', 5);
    const res = await request(app).get(`/events/${event.body.id}/attendees`);
    expect(res.status).toBe(401);
  });

  it('includes user info in each RSVP entry', async () => {
    const event = await createEvent(organizerToken, 'With User', 5);
    const eventId = event.body.id;
    await rsvp(user1Token, eventId);

    const res = await getAttendees(organizerToken, eventId);
    expect(res.body.confirmed[0].user).toBeDefined();
    expect(res.body.confirmed[0].user.email).toBe('user1@test.com');
  });

  it('confirmed list is ordered by createdAt ascending', async () => {
    const event = await createEvent(organizerToken, 'Order', 5);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId);
    await rsvp(user2Token, eventId);
    await rsvp(user3Token, eventId);

    const res = await getAttendees(organizerToken, eventId);
    const emails = res.body.confirmed.map((r: any) => r.user.email);
    expect(emails).toEqual(['user1@test.com', 'user2@test.com', 'user3@test.com']);
  });
});

// ---------------------------------------------------------------------------
// Invite endpoint
// ---------------------------------------------------------------------------

describe('Invite endpoint', () => {
  it('organizer can send an invite', async () => {
    const event = await createEvent(organizerToken, 'Invite Event', 10);
    const res = await request(app)
      .post(`/events/${event.body.id}/invite`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .send({ email: 'guest@test.com' });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Sent');
  });

  it('non-organizer gets 403', async () => {
    const event = await createEvent(organizerToken, 'Invite Event', 10);
    const res = await request(app)
      .post(`/events/${event.body.id}/invite`)
      .set('Authorization', `Bearer ${user1Token}`)
      .send({ email: 'guest@test.com' });
    expect(res.status).toBe(403);
  });

  it('returns 401 without a token', async () => {
    const event = await createEvent(organizerToken, 'No Auth Invite', 5);
    const res = await request(app)
      .post(`/events/${event.body.id}/invite`)
      .send({ email: 'guest@test.com' });
    expect(res.status).toBe(401);
  });

  it('returns 403 for invite to non-existent event', async () => {
    const res = await request(app)
      .post('/events/999999/invite')
      .set('Authorization', `Bearer ${organizerToken}`)
      .send({ email: 'guest@test.com' });
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// Miscellaneous edge cases
// ---------------------------------------------------------------------------

describe('Edge cases', () => {
  it('different events are isolated — RSVPs on one do not affect another', async () => {
    const e1 = await createEvent(organizerToken, 'Event A', 1);
    const e2 = await createEvent(organizerToken, 'Event B', 1);

    await rsvp(user1Token, e1.body.id); // fills Event A
    const res = await rsvp(user1Token, e2.body.id); // Event B still open

    expect(res.body.status).toBe('CONFIRMED');
  });

  it('capacity is per-event, not global', async () => {
    const e1 = await createEvent(organizerToken, 'E1', 1);
    const e2 = await createEvent(organizerToken, 'E2', 1);

    await rsvp(user1Token, e1.body.id);
    await rsvp(user2Token, e2.body.id);

    const a1 = await getAttendees(organizerToken, e1.body.id);
    const a2 = await getAttendees(organizerToken, e2.body.id);

    expect(a1.body.confirmed.length).toBe(1);
    expect(a2.body.confirmed.length).toBe(1);
  });

  it('waitlist correctly counts only CONFIRMED toward capacity (not WAITLISTED)', async () => {
    const event = await createEvent(organizerToken, 'WL Count', 2);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId); // CONFIRMED
    await rsvp(user2Token, eventId); // CONFIRMED (capacity hit)
    await rsvp(user3Token, eventId); // WAITLISTED

    // Cancel user1 → user3 promoted. Capacity should be exactly 2 confirmed.
    await cancelRsvp(user1Token, eventId);

    const attendees = await getAttendees(organizerToken, eventId);
    expect(attendees.body.confirmed.length).toBe(2);
    expect(attendees.body.waitlisted.length).toBe(0);
  });

  it('large waitlist: promoting first slot does not skip anyone', async () => {
    const event = await createEvent(organizerToken, 'Big Wait', 1);
    const eventId = event.body.id;

    await rsvp(user1Token, eventId); // CONFIRMED
    await rsvp(user2Token, eventId); // WAITLISTED #1
    await rsvp(user3Token, eventId); // WAITLISTED #2
    await rsvp(user4Token, eventId); // WAITLISTED #3

    await cancelRsvp(user1Token, eventId); // user2 promoted

    const rsvps = await prisma.rSVP.findMany({
      where: { eventId },
      orderBy: { createdAt: 'asc' },
      include: { user: true },
    });

    const confirmed = rsvps.filter(r => r.status === 'CONFIRMED');
    const waitlisted = rsvps.filter(r => r.status === 'WAITLISTED');

    expect(confirmed.length).toBe(1);
    expect(confirmed[0].user.email).toBe('user2@test.com');
    expect(waitlisted.map(r => r.user.email)).toEqual(['user3@test.com', 'user4@test.com']);
  });
});
