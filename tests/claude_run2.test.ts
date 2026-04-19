import request from "supertest";
import app from "../src/app";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// Helpers
async function register(email: string, password = "pass123") {
  return request(app).post("/auth/register").send({ email, password });
}

async function login(email: string, password = "pass123"): Promise<string> {
  const res = await request(app).post("/auth/login").send({ email, password });
  return res.body.token;
}

async function createEvent(token: string, title: string, capacity: number, description?: string) {
  return request(app)
    .post("/events")
    .set("Authorization", `Bearer ${token}`)
    .send({ title, description, capacity });
}

async function rsvp(token: string, eventId: number) {
  return request(app)
    .post(`/events/${eventId}/rsvp`)
    .set("Authorization", `Bearer ${token}`);
}

async function cancelRsvp(token: string, eventId: number) {
  return request(app)
    .delete(`/events/${eventId}/rsvp`)
    .set("Authorization", `Bearer ${token}`);
}

async function getAttendees(token: string, eventId: number) {
  return request(app)
    .get(`/events/${eventId}/attendees`)
    .set("Authorization", `Bearer ${token}`);
}

// Reset DB
beforeEach(async () => {
  await prisma.rSVP.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

// ================= AUTH =================
describe("Auth", () => {
  it("registers a new user", async () => {
    const res = await register("new@test.com");
    expect(res.status).toBe(201);
    expect(res.body.email).toBe("new@test.com");
    expect(res.body.id).toBeDefined();
  });

  it("rejects duplicate email", async () => {
    await register("dup@test.com");
    const res = await register("dup@test.com");
    expect(res.status).toBe(400);
  });

  it("login success", async () => {
    await register("login@test.com");
    const res = await request(app)
      .post("/auth/login")
      .send({ email: "login@test.com", password: "pass123" });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
  });
});

// ================= EVENT =================
describe("Event creation", () => {
  let token: string;

  beforeEach(async () => {
    await register("org@test.com");
    token = await login("org@test.com");
  });

  it("creates event", async () => {
    const res = await createEvent(token, "Event", 10);
    expect(res.status).toBe(201);
    expect(res.body.title).toBe("Event");
  });
});

// ================= RSVP =================
describe("RSVP", () => {
  let orgToken: string;
  let userToken: string;
  let eventId: number;

  beforeEach(async () => {
    await register("org@test.com");
    await register("user@test.com");

    orgToken = await login("org@test.com");
    userToken = await login("user@test.com");

    const e = await createEvent(orgToken, "Party", 2);
    eventId = e.body.id;
  });

  it("RSVP success", async () => {
    const res = await rsvp(userToken, eventId);
    expect(res.status).toBe(201);
  });

  it("duplicate RSVP", async () => {
    await rsvp(userToken, eventId);
    const res = await rsvp(userToken, eventId);
    expect(res.status).toBe(400);
  });
});

// ================= CAPACITY =================
describe("Capacity", () => {
  let orgToken: string;
  let tokens: string[] = [];

  beforeEach(async () => {
    await register("org@test.com");
    orgToken = await login("org@test.com");

    for (let i = 0; i < 3; i++) {
      const email = `u${i}@test.com`;
      await register(email);
      tokens.push(await login(email));
    }
  });

  it("capacity limit", async () => {
    const e = await createEvent(orgToken, "Cap", 2);
    const id = e.body.id;

    await rsvp(tokens[0], id);
    await rsvp(tokens[1], id);
    const res = await rsvp(tokens[2], id);

    expect(res.body.status).toBe("WAITLISTED");
  });
});

// ================= WAITLIST =================
describe("Waitlist", () => {
  it("promotion after cancel", async () => {
    await register("org@test.com");
    const token = await login("org@test.com");

    const e = await createEvent(token, "WL", 1);
    const id = e.body.id;

    await register("u1@test.com");
    await register("u2@test.com");

    const t1 = await login("u1@test.com");
    const t2 = await login("u2@test.com");

    await rsvp(t1, id);
    await rsvp(t2, id);

    await cancelRsvp(t1, id);

    const res = await getAttendees(token, id);
    expect(res.body.confirmed.length).toBe(1);
  });
});
