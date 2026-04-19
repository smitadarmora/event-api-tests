import request from "supertest";
import app from "../src/app";

// ================= AUTH =================
describe("Auth", () => {

  it("register and login flow", async () => {
    await request(app).post("/auth/register").send({
      email: "user@test.com",
      password: "pass123"
    });

    const res = await request(app).post("/auth/login").send({
      email: "user@test.com",
      password: "pass123"
    });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
  });

});

// ================= RSVP =================
describe("RSVP", () => {

  let eventId: number;

  beforeEach(async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "Event", capacity: 3 });

    eventId = event.body.id;
  });

  it("multiple users within capacity are confirmed", async () => {
    const r1 = await request(app).post(`/events/${eventId}/rsvp`).send({ userId: 1 });
    const r2 = await request(app).post(`/events/${eventId}/rsvp`).send({ userId: 2 });

    expect(r1.body.status).toBe("CONFIRMED");
    expect(r2.body.status).toBe("CONFIRMED");
  });

  it("RSVP beyond capacity is waitlisted", async () => {
    await request(app).post(`/events/${eventId}/rsvp`).send({ userId: 1 });
    await request(app).post(`/events/${eventId}/rsvp`).send({ userId: 2 });
    await request(app).post(`/events/${eventId}/rsvp`).send({ userId: 3 });

    const res = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 4 });

    expect(res.body.status).toBe("WAITLISTED");
  });

  it("RSVP without auth should fail", async () => {
    const res = await request(app).post(`/events/${eventId}/rsvp`);
    expect(res.status).toBe(401);
  });

});

// ================= CAPACITY =================
describe("Capacity", () => {

  it("confirmed count never exceeds capacity", async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "Cap", capacity: 2 });

    const id = event.body.id;

    await request(app).post(`/events/${id}/rsvp`).send({ userId: 1 });
    await request(app).post(`/events/${id}/rsvp`).send({ userId: 2 });
    await request(app).post(`/events/${id}/rsvp`).send({ userId: 3 });

    const res = await request(app).get(`/events/${id}/attendees`);

    expect(res.body.confirmed.length).toBe(2);
    expect(res.body.waitlisted.length).toBe(1);
  });

  it("reject invalid capacity on creation", async () => {
    const res = await request(app)
      .post("/events")
      .send({ title: "Bad", capacity: 0 });

    expect(res.status).toBe(400);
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

  it("cancel waitlisted user does not affect confirmed", async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "WL2", capacity: 1 });

    const id = event.body.id;

    await request(app).post(`/events/${id}/rsvp`).send({ userId: 1 });
    await request(app).post(`/events/${id}/rsvp`).send({ userId: 2 });

    await request(app).delete(`/events/${id}/rsvp`).send({ userId: 2 });

    const res = await request(app).get(`/events/${id}/attendees`);

    expect(res.body.confirmed.length).toBe(1);
  });

});

// ================= EDGE =================
describe("Edge cases", () => {

  it("same user can RSVP to different events", async () => {
    const e1 = await request(app).post("/events").send({ title: "E1", capacity: 2 });
    const e2 = await request(app).post("/events").send({ title: "E2", capacity: 2 });

    const r1 = await request(app).post(`/events/${e1.body.id}/rsvp`).send({ userId: 1 });
    const r2 = await request(app).post(`/events/${e2.body.id}/rsvp`).send({ userId: 1 });

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
  });

  it("concurrent duplicate RSVP", async () => {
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
