import request from "supertest";
import { PrismaClient } from "@prisma/client";
import app from "../../src/app";

const prisma = new PrismaClient();

type AuthUser = {
  email: string;
  password: string;
  token: string;
};

let organizer: AuthUser;
let attendee1: AuthUser;
let attendee2: AuthUser;
let attendee3: AuthUser;
let attendee4: AuthUser;

async function register(email: string, password: string) {
  return request(app).post("/auth/register").send({ email, password });
}

async function login(email: string, password: string) {
  const res = await request(app).post("/auth/login").send({ email, password });
  return res.body.token as string;
}

async function registerAndLogin(email: string, password = "password123"): Promise<AuthUser> {
  const registerRes = await register(email, password);
  expect(registerRes.status).toBe(201);

  const token = await login(email, password);
  expect(token).toBeTruthy();

  return { email, password, token };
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
      description: overrides.description ?? "Event description",
      capacity: overrides.capacity ?? 2,
    });
}

async function rsvp(token: string, eventId: number | string) {
  return request(app)
    .post(`/events/${eventId}/rsvp`)
    .set("Authorization", `Bearer ${token}`);
}

async function cancelRsvp(token: string, eventId: number | string) {
  return request(app)
    .delete(`/events/${eventId}/rsvp`)
    .set("Authorization", `Bearer ${token}`);
}

async function getAttendees(token: string, eventId: number | string) {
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
  it("confirms RSVPs while capacity is still available", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Core", capacity: 2 });
    expect(eventRes.status).toBe(201);

    const firstRsvp = await rsvp(attendee1.token, eventRes.body.id);
    const secondRsvp = await rsvp(attendee2.token, eventRes.body.id);

    expect(firstRsvp.status).toBe(201);
    expect(firstRsvp.body.status).toBe("CONFIRMED");
    expect(secondRsvp.status).toBe(201);
    expect(secondRsvp.body.status).toBe("CONFIRMED");

    const attendeesRes = await getAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed).toHaveLength(2);
    expect(attendeesRes.body.waitlisted).toHaveLength(0);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee1.email,
      attendee2.email,
    ]);
  });

  it("rejects a duplicate RSVP from the same user for the same event", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Duplicate", capacity: 3 });
    expect(eventRes.status).toBe(201);

    const firstRsvp = await rsvp(attendee1.token, eventRes.body.id);
    const duplicateRsvp = await rsvp(attendee1.token, eventRes.body.id);

    expect(firstRsvp.status).toBe(201);
    expect(duplicateRsvp.status).toBe(400);
    expect(duplicateRsvp.body).toEqual({ error: "Already RSVPd" });
  });

  it("allows the same user to RSVP to different events", async () => {
    const eventOne = await createEvent(organizer.token, { title: "Event One", capacity: 1 });
    const eventTwo = await createEvent(organizer.token, { title: "Event Two", capacity: 1 });

    expect(eventOne.status).toBe(201);
    expect(eventTwo.status).toBe(201);

    const first = await rsvp(attendee1.token, eventOne.body.id);
    const second = await rsvp(attendee1.token, eventTwo.body.id);

    expect(first.status).toBe(201);
    expect(first.body.status).toBe("CONFIRMED");
    expect(second.status).toBe(201);
    expect(second.body.status).toBe("CONFIRMED");
  });

  it("returns 404 when RSVPing to a non-existent event", async () => {
    const res = await rsvp(attendee1.token, 999999);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Not found" });
  });
});

describe("Capacity limits and waitlist behavior", () => {
  it("places RSVPs beyond capacity onto the waitlist", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Capacity", capacity: 2 });
    expect(eventRes.status).toBe(201);

    const first = await rsvp(attendee1.token, eventRes.body.id);
    const second = await rsvp(attendee2.token, eventRes.body.id);
    const third = await rsvp(attendee3.token, eventRes.body.id);

    expect(first.body.status).toBe("CONFIRMED");
    expect(second.body.status).toBe("CONFIRMED");
    expect(third.body.status).toBe("WAITLISTED");

    const attendeesRes = await getAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed).toHaveLength(2);
    expect(attendeesRes.body.waitlisted).toHaveLength(1);
    expect(attendeesRes.body.waitlisted[0].user.email).toBe(attendee3.email);
  });

  it("never exceeds event capacity in the confirmed attendee list", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Hard Cap", capacity: 1 });
    expect(eventRes.status).toBe(201);

    const responses = await Promise.all([
      rsvp(attendee1.token, eventRes.body.id),
      rsvp(attendee2.token, eventRes.body.id),
      rsvp(attendee3.token, eventRes.body.id),
    ]);

    expect(responses.every((res) => res.status === 201)).toBe(true);
    expect(responses.filter((res) => res.body.status === "CONFIRMED")).toHaveLength(1);
    expect(responses.filter((res) => res.body.status === "WAITLISTED")).toHaveLength(2);

    const attendeesRes = await getAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.body.confirmed).toHaveLength(1);
    expect(attendeesRes.body.waitlisted).toHaveLength(2);
  });

  it("returns confirmed and waitlisted attendees ordered by RSVP creation time", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Ordering", capacity: 2 });
    expect(eventRes.status).toBe(201);

    await rsvp(attendee1.token, eventRes.body.id);
    await rsvp(attendee2.token, eventRes.body.id);
    await rsvp(attendee3.token, eventRes.body.id);
    await rsvp(attendee4.token, eventRes.body.id);

    const attendeesRes = await getAttendees(organizer.token, eventRes.body.id);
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
  it("promotes the earliest waitlisted RSVP when a confirmed attendee cancels", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Promotion", capacity: 2 });
    expect(eventRes.status).toBe(201);

    await rsvp(attendee1.token, eventRes.body.id);
    await rsvp(attendee2.token, eventRes.body.id);
    await rsvp(attendee3.token, eventRes.body.id);

    const cancelRes = await cancelRsvp(attendee1.token, eventRes.body.id);
    expect(cancelRes.status).toBe(204);

    const attendeesRes = await getAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed).toHaveLength(2);
    expect(attendeesRes.body.waitlisted).toHaveLength(0);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee2.email,
      attendee3.email,
    ]);
  });

  it("promotes from the waitlist in FIFO order across multiple cancellations", async () => {
    const eventRes = await createEvent(organizer.token, { title: "FIFO", capacity: 1 });
    expect(eventRes.status).toBe(201);

    await rsvp(attendee1.token, eventRes.body.id);
    await rsvp(attendee2.token, eventRes.body.id);
    await rsvp(attendee3.token, eventRes.body.id);
    await rsvp(attendee4.token, eventRes.body.id);

    const firstCancellation = await cancelRsvp(attendee1.token, eventRes.body.id);
    expect(firstCancellation.status).toBe(204);

    let attendeesRes = await getAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee2.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee3.email,
      attendee4.email,
    ]);

    const secondCancellation = await cancelRsvp(attendee2.token, eventRes.body.id);
    expect(secondCancellation.status).toBe(204);

    attendeesRes = await getAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee3.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee4.email,
    ]);
  });

  it("does not promote anyone when a waitlisted attendee cancels", async () => {
    const eventRes = await createEvent(organizer.token, { title: "No Promotion", capacity: 1 });
    expect(eventRes.status).toBe(201);

    await rsvp(attendee1.token, eventRes.body.id);
    await rsvp(attendee2.token, eventRes.body.id);
    await rsvp(attendee3.token, eventRes.body.id);

    const cancelRes = await cancelRsvp(attendee2.token, eventRes.body.id);
    expect(cancelRes.status).toBe(204);

    const attendeesRes = await getAttendees(organizer.token, eventRes.body.id);
    expect(attendeesRes.body.confirmed.map((entry: any) => entry.user.email)).toEqual([
      attendee1.email,
    ]);
    expect(attendeesRes.body.waitlisted.map((entry: any) => entry.user.email)).toEqual([
      attendee3.email,
    ]);
  });
});

describe("Edge cases", () => {
  it("rejects event creation with zero or negative capacity", async () => {
    const zeroCapacity = await createEvent(organizer.token, { title: "Zero", capacity: 0 });
    const negativeCapacity = await createEvent(organizer.token, { title: "Negative", capacity: -1 });

    expect(zeroCapacity.status).toBe(400);
    expect(zeroCapacity.body).toEqual({ error: "Capacity > 0 required" });
    expect(negativeCapacity.status).toBe(400);
    expect(negativeCapacity.body).toEqual({ error: "Capacity > 0 required" });
  });

  it("requires authentication for RSVP and attendee listing", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Protected", capacity: 1 });
    expect(eventRes.status).toBe(201);

    const rsvpRes = await request(app).post(`/events/${eventRes.body.id}/rsvp`);
    const attendeesRes = await request(app).get(`/events/${eventRes.body.id}/attendees`);

    expect(rsvpRes.status).toBe(401);
    expect(rsvpRes.body).toEqual({ error: "Unauthorized" });
    expect(attendeesRes.status).toBe(401);
    expect(attendeesRes.body).toEqual({ error: "Unauthorized" });
  });

  it("rejects invalid JWTs on protected routes", async () => {
    const eventRes = await createEvent(organizer.token, { title: "JWT", capacity: 1 });
    expect(eventRes.status).toBe(201);

    const res = await request(app)
      .post(`/events/${eventRes.body.id}/rsvp`)
      .set("Authorization", "Bearer definitely-not-valid");

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "Invalid token" });
  });

  it("returns 404 when canceling an RSVP that does not exist", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Missing RSVP", capacity: 1 });
    expect(eventRes.status).toBe(201);

    const cancelRes = await cancelRsvp(attendee1.token, eventRes.body.id);

    expect(cancelRes.status).toBe(404);
    expect(cancelRes.body).toEqual({ error: "Not found" });
  });

  it("treats a non-numeric event id as not found for RSVP deletion and creation", async () => {
    const createRes = await rsvp(attendee1.token, "abc");
    const deleteRes = await cancelRsvp(attendee1.token, "abc");

    expect(createRes.status).toBe(404);
    expect(createRes.body).toEqual({ error: "Not found" });
    expect(deleteRes.status).toBe(404);
    expect(deleteRes.body).toEqual({ error: "Not found" });
  });

  it("returns empty attendee buckets for an event with no RSVPs", async () => {
    const eventRes = await createEvent(organizer.token, { title: "Empty", capacity: 5 });
    expect(eventRes.status).toBe(201);

    const attendeesRes = await getAttendees(organizer.token, eventRes.body.id);

    expect(attendeesRes.status).toBe(200);
    expect(attendeesRes.body.confirmed).toEqual([]);
    expect(attendeesRes.body.waitlisted).toEqual([]);
  });
});
