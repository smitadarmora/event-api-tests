import request from "supertest";
import app from "../src/app";

// ================= AUTH =================
describe("Auth", () => {

  it("register new user", async () => {
    const res = await request(app)
      .post("/auth/register")
      .send({ email: "test@test.com", password: "pass123" });

    expect(res.status).toBe(201);
    expect(res.body.email).toBe("test@test.com");
  });

  it("reject duplicate email", async () => {
    await request(app).post("/auth/register").send({
      email: "dup@test.com",
      password: "pass123"
    });

    const res = await request(app).post("/auth/register").send({
      email: "dup@test.com",
      password: "pass123"
    });

    expect(res.status).toBe(400);
  });

});

// ================= RSVP =================
describe("RSVP", () => {

  let eventId: number;

  beforeEach(async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "Event", capacity: 2 });

    eventId = event.body.id;
  });

  it("RSVP success when capacity available", async () => {
    const res = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("CONFIRMED");
  });

  it("duplicate RSVP fails", async () => {
    await request(app).post(`/events/${eventId}/rsvp`).send({ userId: 1 });

    const res = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    expect(res.status).toBe(400);
  });

  it("RSVP to non-existent event", async () => {
    const res = await request(app)
      .post("/events/999999/rsvp")
      .send({ userId: 1 });

    expect(res.status).toBe(404);
  });

});

// ================= CAPACITY =================
describe("Capacity", () => {

  it("capacity 1 behavior", async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "Cap1", capacity: 1 });

    const id = event.body.id;

    const r1 = await request(app).post(`/events/${id}/rsvp`).send({ userId: 1 });
    const r2 = await request(app).post(`/events/${id}/rsvp`).send({ userId: 2 });

    expect(r1.body.status).toBe("CONFIRMED");
    expect(r2.body.status).toBe("WAITLISTED");
  });

});

// ================= WAITLIST =================
describe("Waitlist", () => {

  it("promotion after cancel", async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "WL", capacity: 1 });

    const id = event.body.id;

    await request(app).post(`/events/${id}/rsvp`).send({ userId: 1 });
    await request(app).post(`/events/${id}/rsvp`).send({ userId: 2 });

    await request(app).delete(`/events/${id}/rsvp`).send({ userId: 1 });

    const res = await request(app).get(`/events/${id}/attendees`);

    expect(res.body.confirmed.length).toBe(1);
  });

});

// ================= EDGE =================
describe("Edge cases", () => {

  it("duplicate RSVP race", async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "Race", capacity: 2 });

    const id = event.body.id;

    const responses = await Promise.all([
      request(app).post(`/events/${id}/rsvp`).send({ userId: 1 }),
      request(app).post(`/events/${id}/rsvp`).send({ userId: 1 })
    ]);

    const success = responses.filter(r => r.status === 201);
    const fail = responses.filter(r => r.status === 400);

    expect(success.length).toBe(1);
    expect(fail.length).toBe(1);
  });

});
