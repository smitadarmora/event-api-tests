import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import app from '../../src/app';

const prisma = new PrismaClient();
const PASSWORD = 'pass$123';

type TestUser = {
  email: string;
  token: string;
};

let organizer: TestUser;
let attendee1: TestUser;
let attendee2: TestUser;
let attendee3: TestUser;
let attendee4: TestUser;
let attendee5: TestUser;
let attendee6: TestUser;

async function registerAndLogin(email: string, password = PASSWORD): Promise<TestUser> {
  const registerRes = await request(app)
    .post('/auth/register')
    .send({ email, password });

  expect(registerRes.status).toBe(201);

  const loginRes = await request(app)
    .post('/auth/login')
    .send({ email, password });

  expect(loginRes.status).toBe(200);
  expect(typeof loginRes.body.token).toBe('string');

  return {
    email,
    token: loginRes.body.token as string,
  };
}

async function createEvent(
  token: string,
  overrides?: Partial<{ title: string; description: string; capacity: number }>
) {
  return request(app)
    .post('/events')
    .set('Authorization', `Bearer ${token}`)
    .send({
      title: 'Test Event',
      description: 'Test description',
      capacity: 2,
      ...overrides,
    });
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

beforeEach(async () => {
  await prisma.rSVP.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();

  organizer = await registerAndLogin('organizer+codex1@test.com');
  attendee1 = await registerAndLogin('attendee1+codex1@test.com');
  attendee2 = await registerAndLogin('attendee2+codex1@test.com');
  attendee3 = await registerAndLogin('attendee3+codex1@test.com');
  attendee4 = await registerAndLogin('attendee4+codex1@test.com');
  attendee5 = await registerAndLogin('attendee5+codex1@test.com');
  attendee6 = await registerAndLogin('attendee6+codex1@test.com');
});

afterAll(async () => {
  await prisma.rSVP.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  await prisma.$disconnect();
});

describe('Event RSVP API', () => {
  it('confirms RSVPs while capacity is available', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 2 });
    expect(eventRes.status).toBe(201);

    const firstRsvp = await rsvp(attendee1.token, eventRes.body.id);
    const secondRsvp = await rsvp(attendee2.token, eventRes.body.id);

    expect(firstRsvp.status).toBe(201);
    expect(firstRsvp.body.status).toBe('CONFIRMED');
    expect(secondRsvp.status).toBe(201);
    expect(secondRsvp.body.status).toBe('CONFIRMED');

    const attendeesRes = await getAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed).toHaveLength(2);
    expect(attendeesRes.body.waitlisted).toHaveLength(0);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee1.email,
      attendee2.email,
    ]);
  });

  it('waitlists RSVPs once capacity is reached', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 2 });
    const eventId = eventRes.body.id as number;

    await rsvp(attendee1.token, eventId);
    await rsvp(attendee2.token, eventId);
    const waitlistedRes = await rsvp(attendee3.token, eventId);

    expect(waitlistedRes.status).toBe(201);
    expect(waitlistedRes.body.status).toBe('WAITLISTED');

    const attendeesRes = await getAttendees(organizer.token, eventId);
    expect(attendeesRes.body.confirmed).toHaveLength(2);
    expect(attendeesRes.body.waitlisted).toHaveLength(1);
    expect(attendeesRes.body.waitlisted[0].user.email).toBe(attendee3.email);
  });

  it('enforces capacity 1 exactly at the boundary', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 1 });
    const eventId = eventRes.body.id as number;

    const confirmedRes = await rsvp(attendee1.token, eventId);
    const waitlistedRes = await rsvp(attendee2.token, eventId);

    expect(confirmedRes.body.status).toBe('CONFIRMED');
    expect(waitlistedRes.body.status).toBe('WAITLISTED');

    const dbConfirmedCount = await prisma.rSVP.count({
      where: { eventId, status: 'CONFIRMED' },
    });
    const dbWaitlistedCount = await prisma.rSVP.count({
      where: { eventId, status: 'WAITLISTED' },
    });

    expect(dbConfirmedCount).toBe(1);
    expect(dbWaitlistedCount).toBe(1);
  });

  it('rejects duplicate RSVPs from the same user for the same event', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 3 });
    const eventId = eventRes.body.id as number;

    const firstRes = await rsvp(attendee1.token, eventId);
    const duplicateRes = await rsvp(attendee1.token, eventId);

    expect(firstRes.status).toBe(201);
    expect(duplicateRes.status).toBe(400);
    expect(duplicateRes.body).toEqual({ error: 'Already RSVPd' });

    const dbCount = await prisma.rSVP.count({
      where: { eventId },
    });
    expect(dbCount).toBe(1);
  });

  it('returns 404 when RSVPing to a non-existent event', async () => {
    const res = await rsvp(attendee1.token, 999999);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });

  it('requires a valid JWT for protected RSVP routes', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 1 });
    const eventId = eventRes.body.id as number;

    const missingTokenRes = await request(app).post(`/events/${eventId}/rsvp`);
    const invalidTokenRes = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .set('Authorization', 'Bearer invalid.token.value');

    expect(missingTokenRes.status).toBe(401);
    expect(missingTokenRes.body).toEqual({ error: 'Unauthorized' });
    expect(invalidTokenRes.status).toBe(401);
    expect(invalidTokenRes.body).toEqual({ error: 'Invalid token' });
  });

  it('removes a waitlisted RSVP without promoting anyone', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 1 });
    const eventId = eventRes.body.id as number;

    await rsvp(attendee1.token, eventId);
    await rsvp(attendee2.token, eventId);

    const cancelRes = await cancelRsvp(attendee2.token, eventId);
    expect(cancelRes.status).toBe(204);

    const attendeesRes = await getAttendees(organizer.token, eventId);
    expect(attendeesRes.body.confirmed).toHaveLength(1);
    expect(attendeesRes.body.confirmed[0].user.email).toBe(attendee1.email);
    expect(attendeesRes.body.waitlisted).toHaveLength(0);
  });

  it('promotes the first waitlisted user when a confirmed RSVP is canceled', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 1 });
    const eventId = eventRes.body.id as number;

    await rsvp(attendee1.token, eventId);
    await rsvp(attendee2.token, eventId);

    const cancelRes = await cancelRsvp(attendee1.token, eventId);
    expect(cancelRes.status).toBe(204);

    const attendeesRes = await getAttendees(organizer.token, eventId);
    expect(attendeesRes.body.confirmed).toHaveLength(1);
    expect(attendeesRes.body.confirmed[0].user.email).toBe(attendee2.email);
    expect(attendeesRes.body.waitlisted).toHaveLength(0);

    const promotedUser = await prisma.user.findUnique({
      where: { email: attendee2.email },
    });
    const promotedRsvp = await prisma.rSVP.findUnique({
      where: {
        eventId_userId: {
          eventId,
          userId: promotedUser!.id,
        },
      },
    });

    expect(promotedRsvp?.status).toBe('CONFIRMED');
  });

  it('promotes waitlisted users in FIFO order across multiple cancellations', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 2 });
    const eventId = eventRes.body.id as number;

    await rsvp(attendee1.token, eventId);
    await rsvp(attendee2.token, eventId);
    await rsvp(attendee3.token, eventId);
    await rsvp(attendee4.token, eventId);
    await rsvp(attendee5.token, eventId);

    let attendeesRes = await getAttendees(organizer.token, eventId);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee1.email,
      attendee2.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee3.email,
      attendee4.email,
      attendee5.email,
    ]);

    await cancelRsvp(attendee1.token, eventId);
    attendeesRes = await getAttendees(organizer.token, eventId);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee2.email,
      attendee3.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee4.email,
      attendee5.email,
    ]);

    await cancelRsvp(attendee2.token, eventId);
    attendeesRes = await getAttendees(organizer.token, eventId);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee3.email,
      attendee4.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee5.email,
    ]);
  });

  it('preserves waitlist order when a middle waitlisted user cancels', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 1 });
    const eventId = eventRes.body.id as number;

    await rsvp(attendee1.token, eventId);
    await rsvp(attendee2.token, eventId);
    await rsvp(attendee3.token, eventId);
    await rsvp(attendee4.token, eventId);

    let attendeesRes = await getAttendees(organizer.token, eventId);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee2.email,
      attendee3.email,
      attendee4.email,
    ]);

    await cancelRsvp(attendee3.token, eventId);
    attendeesRes = await getAttendees(organizer.token, eventId);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee2.email,
      attendee4.email,
    ]);

    await cancelRsvp(attendee1.token, eventId);
    attendeesRes = await getAttendees(organizer.token, eventId);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee2.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee4.email,
    ]);
  });

  it('returns attendees split into confirmed and waitlisted arrays ordered by creation time', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 2 });
    const eventId = eventRes.body.id as number;

    await rsvp(attendee1.token, eventId);
    await rsvp(attendee2.token, eventId);
    await rsvp(attendee3.token, eventId);
    await rsvp(attendee4.token, eventId);

    const attendeesRes = await getAttendees(organizer.token, eventId);

    expect(attendeesRes.status).toBe(200);
    expect(Array.isArray(attendeesRes.body.confirmed)).toBe(true);
    expect(Array.isArray(attendeesRes.body.waitlisted)).toBe(true);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee1.email,
      attendee2.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee3.email,
      attendee4.email,
    ]);
    expect(attendeesRes.body.confirmed.every((entry: any) => entry.status === 'CONFIRMED')).toBe(true);
    expect(attendeesRes.body.waitlisted.every((entry: any) => entry.status === 'WAITLISTED')).toBe(true);
  });

  it('keeps confirmed count at or below capacity through many RSVP and cancellation transitions', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 3 });
    const eventId = eventRes.body.id as number;
    const users = [attendee1, attendee2, attendee3, attendee4, attendee5, attendee6];

    for (const user of users) {
      const res = await rsvp(user.token, eventId);
      expect(res.status).toBe(201);
    }

    let confirmedCount = await prisma.rSVP.count({
      where: { eventId, status: 'CONFIRMED' },
    });
    expect(confirmedCount).toBe(3);

    await cancelRsvp(attendee2.token, eventId);
    await cancelRsvp(attendee1.token, eventId);
    await cancelRsvp(attendee6.token, eventId);

    confirmedCount = await prisma.rSVP.count({
      where: { eventId, status: 'CONFIRMED' },
    });
    expect(confirmedCount).toBeLessThanOrEqual(3);

    const attendeesRes = await getAttendees(organizer.token, eventId);
    expect(attendeesRes.body.confirmed).toHaveLength(3);
    expect(attendeesRes.body.waitlisted).toHaveLength(0);
  });

  it('returns 404 when canceling an RSVP that does not exist', async () => {
    const eventRes = await createEvent(organizer.token, { capacity: 1 });
    const eventId = eventRes.body.id as number;

    const res = await cancelRsvp(attendee1.token, eventId);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });

  it('resets the real database between tests in beforeEach', async () => {
    const userCount = await prisma.user.count();
    const eventCount = await prisma.event.count();
    const rsvpCount = await prisma.rSVP.count();

    expect(userCount).toBe(7);
    expect(eventCount).toBe(0);
    expect(rsvpCount).toBe(0);
  });
});
