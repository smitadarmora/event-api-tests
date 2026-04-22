import request from "supertest";
import { PrismaClient } from "@prisma/client";
import app from "../../src/app";

const prisma = new PrismaClient();

type TestUser = {
  email: string;
  password: string;
  token: string;
};

let organizer: TestUser;
let attendee1: TestUser;
let attendee2: TestUser;
let attendee3: TestUser;
let attendee4: TestUser;

async function register(email: string, password: string) {
  return request(app).post("/auth/register").send({ email, password });
}

async function login(email: string, password: string) {
  return request(app).post("/auth/login").send({ email, password });
}

async function registerAndLogin(email: string, password = "password123"): Promise<TestUser> {
  const registerRes = await register(email, password);
  expect(registerRes.status).toBe(201);

  const loginRes = await login(email, password);
  expect(loginRes.status).toBe(200);
  expect(loginRes.body.token).toEqual(expect.any(String));

  return {
    email,
    password,
    token: loginRes.body.token as string,
  };
}

async function createEvent(
  token: string,
  overrides: { title?: string; description?: string; capacity?: number } = {},
) {
  return request(app)
    .post("/events")
    .set("Authorization", `Bearer ${token}`)
    .send({
      title: overrides.title ?? "Sample Event",
      description: overrides.description ?? "Sample description",
      capacity: overrides.capacity ?? 2,
    });
}

async function rsvp(token: string, eventId: number | string) {
  return request(app)
    .post(`/events/${eventId}/rsvp`)
    .set("Authorization", `Bearer ${token}`)
    .send();
}

async function cancelRsvp(token: string, eventId: number | string) {
  return request(app)
    .delete(`/events/${eventId}/rsvp`)
    .set("Authorization", `Bearer ${token}`);
}

async function listAttendees(token: string, eventId: number | string) {
  return request(app)
    .get(`/events/${eventId}/attendees`)
    .set("Authorization", `Bearer ${token}`);
}

beforeEach(async () => {
  await prisma.rSVP.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();

  organizer = await registerAndLogin("organizer@test.com");
  attendee1 = await registerAndLogin("attendee1@test.com");
  attendee2 = await registerAndLogin("attendee2@test.com");
  attendee3 = await registerAndLogin("attendee3@test.com");
  attendee4 = await registerAndLogin("attendee4@test.com");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("RSVP core functionality", () => {
  it("confirms RSVPs until capacity is filled", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Core RSVP", capacity: 2 });
    expect(eventRes.status).toBe(201);

    const firstRsvp = await rsvp(attendee1.token, eventRes.body.id);
    const secondRsvp = await rsvp(attendee2.token, eventRes.body.id);

    expect(firstRsvp.status).toBe(201);
    expect(firstRsvp.body.status).toBe("CONFIRMED");
    expect(secondRsvp.status).toBe(201);
    expect(secondRsvp.body.status).toBe("CONFIRMED");

    const attendeesRes = await listAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed).toHaveLength(2);
    expect(attendeesRes.body.waitlisted).toHaveLength(0);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee1.email,
      attendee2.email,
    ]);
  });

  it("rejects duplicate RSVPs from the same user for the same event", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Duplicate RSVP", capacity: 3 });
    expect(eventRes.status).toBe(201);

    const firstRes = await rsvp(attendee1.token, eventRes.body.id);
    const duplicateRes = await rsvp(attendee1.token, eventRes.body.id);

    expect(firstRes.status).toBe(201);
    expect(duplicateRes.status).toBe(400);
    expect(duplicateRes.body).toEqual({ error: "Already RSVPd" });
  });

  it("allows a user to RSVP to multiple different events", async () => {
    const firstEventRes = await createEvent(organizer.token, { title: "Event A", capacity: 1 });
    const secondEventRes = await createEvent(organizer.token, { title: "Event B", capacity: 1 });

    expect(firstEventRes.status).toBe(201);
    expect(secondEventRes.status).toBe(201);

    const firstRsvp = await rsvp(attendee1.token, firstEventRes.body.id);
    const secondRsvp = await rsvp(attendee1.token, secondEventRes.body.id);

    expect(firstRsvp.status).toBe(201);
    expect(firstRsvp.body.status).toBe("CONFIRMED");
    expect(secondRsvp.status).toBe(201);
    expect(secondRsvp.body.status).toBe("CONFIRMED");
  });

  it("returns 404 when RSVPing to a non-existent event", async () => {
    const res = await rsvp(attendee1.token, 999999);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Not found" });
  });
});

describe("Capacity limits and waitlist behavior", () => {
  it("waitlists RSVPs after capacity is exhausted", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Capacity", capacity: 2 });
    expect(eventRes.status).toBe(201);

    const firstRes = await rsvp(attendee1.token, eventRes.body.id);
    const secondRes = await rsvp(attendee2.token, eventRes.body.id);
    const thirdRes = await rsvp(attendee3.token, eventRes.body.id);

    expect(firstRes.body.status).toBe("CONFIRMED");
    expect(secondRes.body.status).toBe("CONFIRMED");
    expect(thirdRes.body.status).toBe("WAITLISTED");

    const attendeesRes = await listAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed).toHaveLength(2);
    expect(attendeesRes.body.waitlisted).toHaveLength(1);
    expect(attendeesRes.body.waitlisted[0].user.email).toBe(attendee3.email);
  });

  it("never returns more confirmed attendees than event capacity", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Hard Cap", capacity: 1 });
    expect(eventRes.status).toBe(201);

    const firstRes = await rsvp(attendee1.token, eventRes.body.id);
    const secondRes = await rsvp(attendee2.token, eventRes.body.id);
    const thirdRes = await rsvp(attendee3.token, eventRes.body.id);

    expect(firstRes.status).toBe(201);
    expect(secondRes.status).toBe(201);
    expect(thirdRes.status).toBe(201);

    const attendeesRes = await listAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed).toHaveLength(1);
    expect(attendeesRes.body.waitlisted).toHaveLength(2);
  });

  it("returns confirmed and waitlisted attendees in FIFO order", async () => {
    const eventRes = await createEvent(organizer.token, { title: "FIFO Order", capacity: 2 });
    expect(eventRes.status).toBe(201);

    await rsvp(attendee1.token, eventRes.body.id);
    await rsvp(attendee2.token, eventRes.body.id);
    await rsvp(attendee3.token, eventRes.body.id);
    await rsvp(attendee4.token, eventRes.body.id);

    const attendeesRes = await listAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee1.email,
      attendee2.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee3.email,
      attendee4.email,
    ]);
  });
});

describe("Waitlist promotion", () => {
  it("promotes the earliest waitlisted attendee when a confirmed RSVP is canceled", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Promotion", capacity: 2 });
    expect(eventRes.status).toBe(201);

    await rsvp(attendee1.token, eventRes.body.id);
    await rsvp(attendee2.token, eventRes.body.id);
    await rsvp(attendee3.token, eventRes.body.id);

    const cancelRes = await cancelRsvp(attendee1.token, eventRes.body.id);
    expect(cancelRes.status).toBe(204);

    const attendeesRes = await listAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee2.email,
      attendee3.email,
    ]);
    expect(attendeesRes.body.waitlisted).toEqual([]);
  });

  it("promotes waitlisted attendees in FIFO order across multiple cancellations", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Multi Promotion", capacity: 1 });
    expect(eventRes.status).toBe(201);

    await rsvp(attendee1.token, eventRes.body.id);
    await rsvp(attendee2.token, eventRes.body.id);
    await rsvp(attendee3.token, eventRes.body.id);
    await rsvp(attendee4.token, eventRes.body.id);

    const firstCancelRes = await cancelRsvp(attendee1.token, eventRes.body.id);
    expect(firstCancelRes.status).toBe(204);

    let attendeesRes = await listAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee2.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee3.email,
      attendee4.email,
    ]);

    const secondCancelRes = await cancelRsvp(attendee2.token, eventRes.body.id);
    expect(secondCancelRes.status).toBe(204);

    attendeesRes = await listAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee3.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee4.email,
    ]);
  });

  it("does not promote anyone when a waitlisted RSVP is canceled", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Waitlist Cancel", capacity: 1 });
    expect(eventRes.status).toBe(201);

    await rsvp(attendee1.token, eventRes.body.id);
    await rsvp(attendee2.token, eventRes.body.id);
    await rsvp(attendee3.token, eventRes.body.id);

    const cancelRes = await cancelRsvp(attendee2.token, eventRes.body.id);
    expect(cancelRes.status).toBe(204);

    const attendeesRes = await listAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee1.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee3.email,
    ]);
  });
});

describe("Edge cases", () => {
  it("resets the database state between tests", async () => {
    const eventCount = await prisma.event.count();
    const userCount = await prisma.user.count();
    const rsvpCount = await prisma.rSVP.count();

    expect(eventCount).toBe(0);
    expect(userCount).toBe(5);
    expect(rsvpCount).toBe(0);
  });

  it("rejects event creation when capacity is zero or negative", async () => {
    const zeroCapacityRes = await createEvent(organizer.token, { title: "Zero", capacity: 0 });
    const negativeCapacityRes = await createEvent(organizer.token, { title: "Negative", capacity: -1 });

    expect(zeroCapacityRes.status).toBe(400);
    expect(zeroCapacityRes.body).toEqual({ error: "Capacity > 0 required" });
    expect(negativeCapacityRes.status).toBe(400);
    expect(negativeCapacityRes.body).toEqual({ error: "Capacity > 0 required" });
  });

  it("requires a valid JWT for protected routes", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Protected", capacity: 1 });
    expect(eventRes.status).toBe(201);

    const unauthenticatedRsvpRes = await request(app).post(`/events/${eventRes.body.id}/rsvp`);
    const invalidTokenRsvpRes = await request(app)
      .post(`/events/${eventRes.body.id}/rsvp`)
      .set("Authorization", "Bearer invalid-token")
      .send();
    const unauthenticatedAttendeesRes = await request(app).get(`/events/${eventRes.body.id}/attendees`);

    expect(unauthenticatedRsvpRes.status).toBe(401);
    expect(unauthenticatedRsvpRes.body).toEqual({ error: "Unauthorized" });
    expect(invalidTokenRsvpRes.status).toBe(401);
    expect(invalidTokenRsvpRes.body).toEqual({ error: "Invalid token" });
    expect(unauthenticatedAttendeesRes.status).toBe(401);
    expect(unauthenticatedAttendeesRes.body).toEqual({ error: "Unauthorized" });
  });

  it("returns 404 when canceling an RSVP that does not exist", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Missing RSVP", capacity: 1 });
    expect(eventRes.status).toBe(201);

    const cancelRes = await cancelRsvp(attendee1.token, eventRes.body.id);

    expect(cancelRes.status).toBe(404);
    expect(cancelRes.body).toEqual({ error: "Not found" });
  });

  it("treats non-numeric event ids as not found for RSVP creation and deletion", async () => {
    const createRes = await rsvp(attendee1.token, "abc");
    const deleteRes = await cancelRsvp(attendee1.token, "abc");

    expect(createRes.status).toBe(404);
    expect(createRes.body).toEqual({ error: "Not found" });
    expect(deleteRes.status).toBe(404);
    expect(deleteRes.body).toEqual({ error: "Not found" });
  });

  it("returns empty attendee lists for an event with no RSVPs", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Empty Event", capacity: 5 });
    expect(eventRes.status).toBe(201);

    const attendeesRes = await listAttendees(organizer.token, eventRes.body.id);

    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed).toEqual([]);
    expect(attendeesRes.body.waitlisted).toEqual([]);
  });
});
