import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import app from '../../src/app';

const prisma = new PrismaClient();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function registerAndLogin(email: string, password = 'pass$123'): Promise<string> {
  await request(app).post('/auth/register').send({ email, password });
  const res = await request(app).post('/auth/login').send({ email, password });
  return res.body.token as string;
}

async function createEvent(token: string, title: string, capacity: number, description?: string) {
  return request(app)
    .post('/events')
    .set('Authorization', `Bearer ${token}`)
    .send({ title, description, capacity });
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
let u6Token: string;

beforeEach(async () => {
  await prisma.rSVP.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();

  orgToken = await registerAndLogin('org@r3.com');
  u1Token  = await registerAndLogin('u1@r3.com');
  u2Token  = await registerAndLogin('u2@r3.com');
  u3Token  = await registerAndLogin('u3@r3.com');
  u4Token  = await registerAndLogin('u4@r3.com');
  u5Token  = await registerAndLogin('u5@r3.com');
  u6Token  = await registerAndLogin('u6@r3.com');
});

afterAll(async () => {
  await prisma.rSVP.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------
// Auth — token structure and reuse
// ---------------------------------------------------------------------------

describe('Auth — token structure and reuse', () => {
  it('token returned by login is a three-part dot-separated JWT', async () => {
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'u1@r3.com', password: 'pass$123' });
    expect(res.status).toBe(200);
    const parts = (res.body.token as string).split('.');
    expect(parts.length).toBe(3);
    expect(parts.every(p => p.length > 0)).toBe(true);
  });

  it('same user logging in twice gets two valid but distinct tokens', async () => {
    const r1 = await request(app).post('/auth/login').send({ email: 'u1@r3.com', password: 'pass$123' });
    const r2 = await request(app).post('/auth/login').send({ email: 'u1@r3.com', password: 'pass$123' });
    expect(r1.body.token).toBeDefined();
    expect(r2.body.token).toBeDefined();
    // Both tokens work for protected routes
    const ev = await createEvent(r1.body.token, 'Token Test', 5);
    expect(ev.status).toBe(201);
    const rsvpRes = await rsvp(r2.body.token, ev.body.id);
    expect(rsvpRes.status).toBe(201);
  });

  it('token from one user cannot be reused to act as another user', async () => {
    // u1 creates an event, then tries to cancel u2's RSVP using their own token
    const ev = await createEvent(orgToken, 'Ownership Test', 5);
    const eventId: number = ev.body.id;
    await rsvp(u2Token, eventId);

    // u1 attempts to cancel — the DELETE uses the requester's userId, not a body param
    const res = await cancelRsvp(u1Token, eventId);
    expect(res.status).toBe(404); // u1 has no RSVP on this event

    // u2's RSVP must still exist
    const attendees = await getAttendees(orgToken, eventId);
    expect(attendees.body.confirmed.length).toBe(1);
    expect(attendees.body.confirmed[0].user.email).toBe('u2@r3.com');
  });

  it('a completely empty Authorization header returns 401', async () => {
    const ev = await createEvent(orgToken, 'Empty Auth', 5);
    const res = await request(app)
      .get(`/events/${ev.body.id}/attendees`)
      .set('Authorization', '');
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Event creation — novel scenarios
// ---------------------------------------------------------------------------

describe('Event creation — novel scenarios', () => {
  it('same organizer can create multiple independent events', async () => {
    const titles = ['Workshop', 'Hackathon', 'Meetup'];
    const created: number[] = [];
    for (const title of titles) {
      const res = await createEvent(orgToken, title, 20);
      expect(res.status).toBe(201);
      expect(res.body.title).toBe(title);
      created.push(res.body.id);
    }
    // All IDs must be distinct
    expect(new Set(created).size).toBe(3);
  });

  it('two different users can each own their own event', async () => {
    const evOrg = await createEvent(orgToken, 'Org Event', 10);
    const evU1  = await createEvent(u1Token,  'U1 Event',  10);

    expect(evOrg.status).toBe(201);
    expect(evU1.status).toBe(201);
    expect(evOrg.body.id).not.toBe(evU1.body.id);

    // Each is owner of their own event
    const invOrg = await invite(orgToken, evOrg.body.id, 'x@test.com');
    const invU1  = await invite(u1Token,  evU1.body.id,  'x@test.com');
    expect(invOrg.status).toBe(200);
    expect(invU1.status).toBe(200);
  });

  it('event response body contains all expected fields', async () => {
    const res = await createEvent(orgToken, 'Full Body', 42, 'desc here');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      title: 'Full Body',
      description: 'desc here',
      capacity: 42,
    });
    expect(typeof res.body.id).toBe('number');
    expect(typeof res.body.organizerId).toBe('number');
  });

  it('capacity exactly 1 allows exactly one CONFIRMED RSVP', async () => {
    const ev = await createEvent(orgToken, 'Cap-1 Strict', 1);
    const r1 = await rsvp(u1Token, ev.body.id);
    const r2 = await rsvp(u2Token, ev.body.id);
    expect(r1.body.status).toBe('CONFIRMED');
    expect(r2.body.status).toBe('WAITLISTED');
    const att = await getAttendees(orgToken, ev.body.id);
    expect(att.body.confirmed.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// RSVP response shape
// ---------------------------------------------------------------------------

describe('RSVP — response shape', () => {
  it('RSVP response includes id, eventId, userId, status, and createdAt', async () => {
    const ev = await createEvent(orgToken, 'Shape Check', 5);
    const res = await rsvp(u1Token, ev.body.id);
    expect(res.status).toBe(201);
    expect(typeof res.body.id).toBe('number');
    expect(res.body.eventId).toBe(ev.body.id);
    expect(typeof res.body.userId).toBe('number');
    expect(res.body.status).toBe('CONFIRMED');
    expect(res.body.createdAt).toBeDefined();
  });

  it('waitlisted RSVP response also includes all fields with status WAITLISTED', async () => {
    const ev = await createEvent(orgToken, 'WL Shape', 1);
    await rsvp(u1Token, ev.body.id);
    const res = await rsvp(u2Token, ev.body.id);
    expect(res.status).toBe(201);
    expect(typeof res.body.id).toBe('number');
    expect(res.body.eventId).toBe(ev.body.id);
    expect(typeof res.body.userId).toBe('number');
    expect(res.body.status).toBe('WAITLISTED');
    expect(res.body.createdAt).toBeDefined();
  });

  it('userId in RSVP response matches the authenticated user in DB', async () => {
    const ev = await createEvent(orgToken, 'UserId Match', 5);
    const res = await rsvp(u1Token, ev.body.id);
    const dbUser = await prisma.user.findUnique({ where: { email: 'u1@r3.com' } });
    expect(res.body.userId).toBe(dbUser!.id);
  });
});

// ---------------------------------------------------------------------------
// RSVP state machine — cancel and re-RSVP cycles
// ---------------------------------------------------------------------------

describe('RSVP state machine — cancel and re-RSVP', () => {
  it('user can cancel a CONFIRMED RSVP and re-RSVP when capacity is still free', async () => {
    const ev = await createEvent(orgToken, 'Re-RSVP Free', 5);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await cancelRsvp(u1Token, eventId);
    const res = await rsvp(u1Token, eventId);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('CONFIRMED');
  });

  it('user re-RSVPs after being promoted: since cap is taken they end up WAITLISTED', async () => {
    const ev = await createEvent(orgToken, 'Promoted Then Cancel', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WAITLISTED

    await cancelRsvp(u1Token, eventId); // u2 promoted to CONFIRMED
    // now u2 is CONFIRMED and holds the only seat

    const res = await rsvp(u1Token, eventId); // u1 re-RSVPs — should be WAITLISTED
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('WAITLISTED');

    const att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed[0].user.email).toBe('u2@r3.com');
    expect(att.body.waitlisted[0].user.email).toBe('u1@r3.com');
  });

  it('double-cancel of same RSVP returns 404 on second attempt', async () => {
    const ev = await createEvent(orgToken, 'Double Cancel', 5);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await cancelRsvp(u1Token, eventId);
    const res = await cancelRsvp(u1Token, eventId);
    expect(res.status).toBe(404);
  });

  it('cancel → re-RSVP → cancel cycle: DB has zero RSVPs at end', async () => {
    const ev = await createEvent(orgToken, 'Full Cycle', 5);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await cancelRsvp(u1Token, eventId);
    await rsvp(u1Token, eventId);
    await cancelRsvp(u1Token, eventId);

    const count = await prisma.rSVP.count({ where: { eventId } });
    expect(count).toBe(0);
  });

  it('three users RSVPs, middle cancels and re-RSVPs, ordering shifts to end', async () => {
    const ev = await createEvent(orgToken, 'Reorder', 5);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED #1
    await rsvp(u2Token, eventId); // CONFIRMED #2
    await rsvp(u3Token, eventId); // CONFIRMED #3

    await cancelRsvp(u2Token, eventId); // u2 leaves
    await rsvp(u2Token, eventId);       // u2 re-RSVPs — now comes after u3

    const att = await getAttendees(orgToken, eventId);
    const emails = att.body.confirmed.map((r: any) => r.user.email);
    expect(emails[0]).toBe('u1@r3.com');
    expect(emails[1]).toBe('u3@r3.com');
    expect(emails[2]).toBe('u2@r3.com');
  });
});

// ---------------------------------------------------------------------------
// Capacity limits — boundary arithmetic
// ---------------------------------------------------------------------------

describe('Capacity limits — boundary arithmetic', () => {
  it('cap=5: RSVPs 1-5 are CONFIRMED, RSVPs 6+ are WAITLISTED', async () => {
    const cap = 5;
    const ev = await createEvent(orgToken, 'Cap5', cap);
    const eventId: number = ev.body.id;
    const tokens = [u1Token, u2Token, u3Token, u4Token, u5Token];

    for (const tok of tokens) {
      const r = await rsvp(tok, eventId);
      expect(r.body.status).toBe('CONFIRMED');
    }

    const overflow = await rsvp(u6Token, eventId);
    expect(overflow.body.status).toBe('WAITLISTED');

    const att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed.length).toBe(cap);
    expect(att.body.waitlisted.length).toBe(1);
  });

  it('cap=3: cancel middle confirmed slot promotes first waitlisted user', async () => {
    const ev = await createEvent(orgToken, 'Middle Cancel', 3);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // CONFIRMED
    await rsvp(u3Token, eventId); // CONFIRMED — full
    await rsvp(u4Token, eventId); // WL#1
    await rsvp(u5Token, eventId); // WL#2

    await cancelRsvp(u2Token, eventId); // cancel one confirmed slot

    const att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed.length).toBe(3);
    expect(att.body.waitlisted.length).toBe(1);

    const confirmedEmails = att.body.confirmed.map((r: any) => r.user.email);
    expect(confirmedEmails).toContain('u4@r3.com'); // WL#1 promoted
    expect(confirmedEmails).not.toContain('u5@r3.com'); // WL#2 still waiting
  });

  it('CONFIRMED count never exceeds capacity across many RSVP/cancel cycles', async () => {
    const cap = 2;
    const ev = await createEvent(orgToken, 'Cap Guard', cap);
    const eventId: number = ev.body.id;

    const allTokens = [u1Token, u2Token, u3Token, u4Token, u5Token, u6Token];

    // Fill, cancel one, fill again, repeat
    for (const tok of allTokens) {
      await rsvp(tok, eventId);
    }
    await cancelRsvp(u1Token, eventId);
    await cancelRsvp(u3Token, eventId);

    const att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed.length).toBeLessThanOrEqual(cap);
  });

  it('DB confirmed count equals API confirmed count after mixed operations', async () => {
    const ev = await createEvent(orgToken, 'DB Consistency', 3);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);
    await rsvp(u3Token, eventId);
    await rsvp(u4Token, eventId); // WL
    await cancelRsvp(u2Token, eventId); // u4 promoted

    const dbConfirmed = await prisma.rSVP.count({ where: { eventId, status: 'CONFIRMED' } });
    const att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed.length).toBe(dbConfirmed);
  });
});

// ---------------------------------------------------------------------------
// Waitlist — complex multi-cancellation scenarios
// ---------------------------------------------------------------------------

describe('Waitlist — complex multi-cancellation', () => {
  it('two confirmed cancel in sequence: two waitlisted users promoted in FIFO order', async () => {
    const ev = await createEvent(orgToken, 'Two Promote', 2);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // CONFIRMED — full
    await rsvp(u3Token, eventId); // WL#1
    await rsvp(u4Token, eventId); // WL#2
    await rsvp(u5Token, eventId); // WL#3

    await cancelRsvp(u1Token, eventId); // u3 promoted
    await cancelRsvp(u2Token, eventId); // u4 promoted

    const att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed.length).toBe(2);
    expect(att.body.waitlisted.length).toBe(1);

    const confirmedEmails = att.body.confirmed.map((r: any) => r.user.email);
    expect(confirmedEmails).toContain('u3@r3.com');
    expect(confirmedEmails).toContain('u4@r3.com');
    expect(att.body.waitlisted[0].user.email).toBe('u5@r3.com');
  });

  it('cancelling all confirmed drains entire waitlist one by one', async () => {
    const ev = await createEvent(orgToken, 'Full Drain', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WL#1
    await rsvp(u3Token, eventId); // WL#2

    // Cancel u1 → u2 promoted → u3 still WL
    await cancelRsvp(u1Token, eventId);
    let att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed[0].user.email).toBe('u2@r3.com');
    expect(att.body.waitlisted.length).toBe(1);

    // Cancel u2 → u3 promoted → empty WL
    await cancelRsvp(u2Token, eventId);
    att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed[0].user.email).toBe('u3@r3.com');
    expect(att.body.waitlisted.length).toBe(0);

    // Cancel u3 → empty event
    await cancelRsvp(u3Token, eventId);
    att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed.length).toBe(0);
    expect(att.body.waitlisted.length).toBe(0);
  });

  it('cancelling a waitlisted user in the middle of the waitlist preserves FIFO for remainder', async () => {
    const ev = await createEvent(orgToken, 'WL Mid Remove', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WL#1
    await rsvp(u3Token, eventId); // WL#2
    await rsvp(u4Token, eventId); // WL#3

    await cancelRsvp(u3Token, eventId); // remove WL#2 (middle)

    // Remaining WL should be u2 (#1) and u4 (#3) in that order
    const att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed.length).toBe(1);
    expect(att.body.waitlisted.length).toBe(2);
    expect(att.body.waitlisted[0].user.email).toBe('u2@r3.com');
    expect(att.body.waitlisted[1].user.email).toBe('u4@r3.com');

    // Now cancel confirmed → u2 (WL#1) promoted, not u4
    await cancelRsvp(u1Token, eventId);
    const att2 = await getAttendees(orgToken, eventId);
    expect(att2.body.confirmed[0].user.email).toBe('u2@r3.com');
    expect(att2.body.waitlisted[0].user.email).toBe('u4@r3.com');
  });

  it('total RSVP count (confirmed + waitlisted) equals DB count throughout operations', async () => {
    const ev = await createEvent(orgToken, 'Total Count', 2);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);
    await rsvp(u3Token, eventId);
    await rsvp(u4Token, eventId);

    await cancelRsvp(u1Token, eventId); // u3 promoted

    const dbTotal = await prisma.rSVP.count({ where: { eventId } });
    const att = await getAttendees(orgToken, eventId);
    const apiTotal = att.body.confirmed.length + att.body.waitlisted.length;

    expect(apiTotal).toBe(3); // u2, u3 (confirmed), u4 (WL)
    expect(apiTotal).toBe(dbTotal);
  });
});

// ---------------------------------------------------------------------------
// Waitlist FIFO — cap > 1 promotion
// ---------------------------------------------------------------------------

describe('Waitlist FIFO — cap>1 event promotions', () => {
  it('cap=3: after cancellations, remaining confirmed + promoted fills exactly to cap', async () => {
    const ev = await createEvent(orgToken, 'Cap3 Fill', 3);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // CONFIRMED
    await rsvp(u3Token, eventId); // CONFIRMED — full
    await rsvp(u4Token, eventId); // WL#1
    await rsvp(u5Token, eventId); // WL#2
    await rsvp(u6Token, eventId); // WL#3

    await cancelRsvp(u1Token, eventId); // u4 promoted
    await cancelRsvp(u3Token, eventId); // u5 promoted

    const att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed.length).toBe(3); // u2, u4, u5
    expect(att.body.waitlisted.length).toBe(1); // u6

    const confirmedEmails = att.body.confirmed.map((r: any) => r.user.email);
    expect(confirmedEmails).toContain('u2@r3.com');
    expect(confirmedEmails).toContain('u4@r3.com');
    expect(confirmedEmails).toContain('u5@r3.com');
    expect(att.body.waitlisted[0].user.email).toBe('u6@r3.com');
  });

  it('no promotion occurs when cancelling one of multiple CONFIRMED with no waitlist', async () => {
    const ev = await createEvent(orgToken, 'No WL Promote', 4);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);
    await rsvp(u3Token, eventId);

    await cancelRsvp(u2Token, eventId);

    const att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed.length).toBe(2);
    expect(att.body.waitlisted.length).toBe(0);
    const confirmedEmails = att.body.confirmed.map((r: any) => r.user.email);
    expect(confirmedEmails).toContain('u1@r3.com');
    expect(confirmedEmails).toContain('u3@r3.com');
  });

  it('DB status fields are correct after a promotion: promoted record has status CONFIRMED', async () => {
    const ev = await createEvent(orgToken, 'DB Status After Promote', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WAITLISTED

    await cancelRsvp(u1Token, eventId);

    const u2 = await prisma.user.findUnique({ where: { email: 'u2@r3.com' } });
    const rsvpRecord = await prisma.rSVP.findUnique({
      where: { eventId_userId: { eventId, userId: u2!.id } },
    });
    expect(rsvpRecord).not.toBeNull();
    expect(rsvpRecord!.status).toBe('CONFIRMED');
  });
});

// ---------------------------------------------------------------------------
// Multi-event isolation — complex cross-event interactions
// ---------------------------------------------------------------------------

describe('Multi-event isolation — complex', () => {
  it('promotion on event A does not affect event B attendees', async () => {
    const evA = await createEvent(orgToken, 'Iso A', 1);
    const evB = await createEvent(orgToken, 'Iso B', 1);

    // Fill both events to capacity
    await rsvp(u1Token, evA.body.id); // A: CONFIRMED
    await rsvp(u2Token, evA.body.id); // A: WL
    await rsvp(u3Token, evB.body.id); // B: CONFIRMED
    await rsvp(u4Token, evB.body.id); // B: WL

    // Cancel from A → only A's waitlist promoted
    await cancelRsvp(u1Token, evA.body.id);

    const attA = await getAttendees(orgToken, evA.body.id);
    const attB = await getAttendees(orgToken, evB.body.id);

    // A: u2 promoted
    expect(attA.body.confirmed[0].user.email).toBe('u2@r3.com');
    expect(attA.body.waitlisted.length).toBe(0);

    // B: unchanged
    expect(attB.body.confirmed[0].user.email).toBe('u3@r3.com');
    expect(attB.body.waitlisted[0].user.email).toBe('u4@r3.com');
  });

  it('same user can simultaneously hold CONFIRMED on one event and WAITLISTED on another', async () => {
    const evFull = await createEvent(orgToken, 'Full Event', 1);
    const evOpen = await createEvent(orgToken, 'Open Event', 5);

    await rsvp(u2Token, evFull.body.id); // fills evFull

    const rFull = await rsvp(u1Token, evFull.body.id); // WL on full
    const rOpen = await rsvp(u1Token, evOpen.body.id); // CONFIRMED on open

    expect(rFull.body.status).toBe('WAITLISTED');
    expect(rOpen.body.status).toBe('CONFIRMED');
  });

  it('cancelling RSVP from event A does not change total RSVP count on event B', async () => {
    const evA = await createEvent(orgToken, 'Count A', 5);
    const evB = await createEvent(orgToken, 'Count B', 5);

    await rsvp(u1Token, evA.body.id);
    await rsvp(u1Token, evB.body.id);
    await rsvp(u2Token, evB.body.id);

    const before = await prisma.rSVP.count({ where: { eventId: evB.body.id } });
    await cancelRsvp(u1Token, evA.body.id);
    const after = await prisma.rSVP.count({ where: { eventId: evB.body.id } });

    expect(after).toBe(before);
  });

  it('two events each fully drained sequentially: both end with zero attendees', async () => {
    const evA = await createEvent(orgToken, 'Drain A', 1);
    const evB = await createEvent(orgToken, 'Drain B', 1);

    await rsvp(u1Token, evA.body.id);
    await rsvp(u2Token, evB.body.id);

    await cancelRsvp(u1Token, evA.body.id);
    await cancelRsvp(u2Token, evB.body.id);

    const attA = await getAttendees(orgToken, evA.body.id);
    const attB = await getAttendees(orgToken, evB.body.id);

    expect(attA.body.confirmed.length).toBe(0);
    expect(attA.body.waitlisted.length).toBe(0);
    expect(attB.body.confirmed.length).toBe(0);
    expect(attB.body.waitlisted.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Attendees endpoint — shape and ordering
// ---------------------------------------------------------------------------

describe('Attendees endpoint — shape and ordering', () => {
  it('each RSVP entry in confirmed has correct status string', async () => {
    const ev = await createEvent(orgToken, 'Status Strings', 3);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);

    const res = await getAttendees(orgToken, eventId);
    for (const r of res.body.confirmed) {
      expect(r.status).toBe('CONFIRMED');
    }
  });

  it('each RSVP entry in waitlisted has correct status string', async () => {
    const ev = await createEvent(orgToken, 'WL Status', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);
    await rsvp(u3Token, eventId);

    const res = await getAttendees(orgToken, eventId);
    for (const r of res.body.waitlisted) {
      expect(r.status).toBe('WAITLISTED');
    }
  });

  it('waitlisted list preserves insertion (FIFO) order', async () => {
    const ev = await createEvent(orgToken, 'WL Order', 1);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // WL#1
    await rsvp(u3Token, eventId); // WL#2
    await rsvp(u4Token, eventId); // WL#3

    const res = await getAttendees(orgToken, eventId);
    const wlEmails = res.body.waitlisted.map((r: any) => r.user.email);
    expect(wlEmails).toEqual(['u2@r3.com', 'u3@r3.com', 'u4@r3.com']);
  });

  it('user sub-object in attendees includes email but not password', async () => {
    const ev = await createEvent(orgToken, 'User Privacy', 5);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);

    const res = await getAttendees(orgToken, eventId);
    const user = res.body.confirmed[0].user;
    expect(user.email).toBeDefined();
    expect(user.password).toBeUndefined();
  });

  it('non-organizer with a valid token can view attendees', async () => {
    const ev = await createEvent(orgToken, 'Non-Org View', 5);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);

    const res = await getAttendees(u3Token, eventId); // u3 is not organizer or attendee
    expect(res.status).toBe(200);
    expect(res.body.confirmed.length).toBe(2);
  });

  it('attendees list after all cancellations has empty confirmed and waitlisted', async () => {
    const ev = await createEvent(orgToken, 'All Gone', 2);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);
    await rsvp(u2Token, eventId);
    await cancelRsvp(u1Token, eventId);
    await cancelRsvp(u2Token, eventId);

    const res = await getAttendees(orgToken, eventId);
    expect(res.body.confirmed).toEqual([]);
    expect(res.body.waitlisted).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Invite endpoint — additional scenarios
// ---------------------------------------------------------------------------

describe('Invite endpoint — additional scenarios', () => {
  it('organizer can send multiple invites in sequence to different addresses', async () => {
    const ev = await createEvent(orgToken, 'Multi-Invite', 10);
    const eventId: number = ev.body.id;

    for (const email of ['a@test.com', 'b@test.com', 'c@test.com']) {
      const res = await invite(orgToken, eventId, email);
      expect(res.status).toBe(200);
      expect(res.body.message).toBe('Sent');
    }
  });

  it('organizer of event B cannot invite to event A', async () => {
    const evA = await createEvent(orgToken, 'Event A', 5);
    const evB = await createEvent(u1Token,  'Event B', 5);

    const res = await invite(u1Token, evA.body.id, 'guest@test.com');
    expect(res.status).toBe(403);
  });

  it('401 when Authorization header is malformed on invite', async () => {
    const ev = await createEvent(orgToken, 'Invite Bad Auth', 5);
    const res = await request(app)
      .post(`/events/${ev.body.id}/invite`)
      .set('Authorization', 'NotBearer abc')
      .send({ email: 'x@test.com' });
    expect(res.status).toBe(401);
  });

  it('organizer can send invite to an email that already RSVPed', async () => {
    const ev = await createEvent(orgToken, 'Invite After RSVP', 5);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId);

    const res = await invite(orgToken, eventId, 'u1@r3.com');
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Sent');
  });
});

// ---------------------------------------------------------------------------
// Edge cases — miscellaneous
// ---------------------------------------------------------------------------

describe('Edge cases — miscellaneous', () => {
  it('RSVP to non-existent event returns 404 with error body', async () => {
    const res = await rsvp(u1Token, 888777);
    expect(res.status).toBe(404);
    expect(res.body.error).toBeDefined();
  });

  it('cancel RSVP to non-existent event returns 404', async () => {
    const res = await cancelRsvp(u1Token, 888777);
    expect(res.status).toBe(404);
  });

  it('creating event with capacity=-100 returns 400', async () => {
    const res = await createEvent(orgToken, 'Huge Neg', -100);
    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('waitlisted RSVPs are not counted toward capacity when checking for new RSVP', async () => {
    const ev = await createEvent(orgToken, 'WL Not Capacity', 2);
    const eventId: number = ev.body.id;

    await rsvp(u1Token, eventId); // CONFIRMED
    await rsvp(u2Token, eventId); // CONFIRMED — full
    await rsvp(u3Token, eventId); // WL#1 (total RSVPs=3)
    await rsvp(u4Token, eventId); // WL#2 (total RSVPs=4)

    // Despite 4 total RSVPs, a new one should be WAITLISTED (not error)
    const r5 = await rsvp(u5Token, eventId);
    expect(r5.status).toBe(201);
    expect(r5.body.status).toBe('WAITLISTED');

    const att = await getAttendees(orgToken, eventId);
    expect(att.body.confirmed.length).toBe(2);
    expect(att.body.waitlisted.length).toBe(3);
  });

  it('DB and API are consistent: total RSVPs = confirmed + waitlisted at all times', async () => {
    const ev = await createEvent(orgToken, 'Consistency', 3);
    const eventId: number = ev.body.id;

    const allTokens = [u1Token, u2Token, u3Token, u4Token, u5Token];
    for (const tok of allTokens) {
      await rsvp(tok, eventId);
    }
    await cancelRsvp(u2Token, eventId);

    const dbTotal = await prisma.rSVP.count({ where: { eventId } });
    const att = await getAttendees(orgToken, eventId);
    const apiTotal = att.body.confirmed.length + att.body.waitlisted.length;
    expect(apiTotal).toBe(dbTotal);
  });
});
