import request from "supertest";
import app from "../src/app";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// Helpers
async function register(email: string, password = "password123") {
  return request(app).post("/auth/register").send({ email, password });
}

async function login(email: string, password = "password123") {
  const res = await request(app).post("/auth/login").send({ email, password });
  return res.body.token as string;
}

async function createEvent(token: string, overrides: any = {}) {
  return request(app)
    .post("/events")
    .set("Authorization", `Bearer ${token}`)
    .send({ title: "Test Event", capacity: 5, ...overrides });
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
describe("Authentication", () => {
  describe("POST /auth/register", () => {
    it("registers a new user", async () => {
      const res = await register("new@test.com");
      expect(res.status).toBe(201);
      expect(res.body.id).toBeDefined();
      expect(res.body.email).toBe("new@test.com");
    });

    it("rejects duplicate email", async () => {
      await register("dup@test.com");
      const res = await register("dup@test.com");
      expect(res.status).toBe(400);
    });
  });

  describe("POST /auth/login", () => {
    beforeEach(async () => {
      await register("user@test.com", "correct");
    });

    it("login success", async () => {
      const res = await request(app)
        .post("/auth/login")
        .send({ email: "user@test.com", password: "correct" });

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();
    });

    it("wrong password", async () => {
      const res = await request(app)
        .post("/auth/login")
        .send({ email: "user@test.com", password: "wrong" });

      expect(res.status).toBe(401);
    });
  });
});

// ================= EVENT =================
describe("Event Creation", () => {
  let token: string;

  beforeEach(async () => {
    await register("org@test.com");
    token = await login("org@test.com");
  });

  it("creates event", async () => {
    const res = await createEvent(token, { capacity: 10 });
    expect(res.status).toBe(201);
  });

  it("rejects capacity 0", async () => {
    const res = await createEvent(token, { capacity: 0 });
    expect(res.status).toBe(400);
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

    const e = await createEvent(orgToken, {});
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

// ================= WAITLIST =================
describe("Waitlist", () => {
  it("promotion works", async () => {
    await register("org@test.com");
    const token = await login("org@test.com");

    const e = await createEvent(token, { capacity: 1 });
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
