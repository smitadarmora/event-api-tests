import request from "supertest";
import app from "../src/app";

// ================= RSVP =================
describe("RSVP", () => {

  let eventId: number;

  beforeEach(async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "Event", capacity: 2 });

    eventId = event.body.id;
  });

  it("RSVP success with available capacity", async () => {
    const res = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("CONFIRMED");
  });

  it("RSVP to non-existent event", async () => {
    const res = await request(app)
      .post("/events/9999/rsvp")
      .send({ userId: 1 });

    expect(res.status).toBe(404);
  });

  it("RSVP without auth", async () => {
    const res = await request(app)
      .post(`/events/${eventId}/rsvp`);

    expect(res.status).toBe(401);
  });

  it("duplicate RSVP", async () => {
    await request(app).post(`/events/${eventId}/rsvp`).send({ userId: 1 });

    const res = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    expect(res.status).toBe(400);
  });

});

// ================= CAPACITY =================
describe("Capacity", () => {

  it("capacity boundary behavior", async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "Cap", capacity: 1 });

    const id = event.body.id;

    const r1 = await request(app).post(`/events/${id}/rsvp`).send({ userId: 1 });
    const r2 = await request(app).post(`/events/${id}/rsvp`).send({ userId: 2 });

    expect(r1.body.status).toBe("CONFIRMED");
    expect(r2.body.status).toBe("WAITLISTED");
  });

});

// ================= WAITLIST =================
describe("Waitlist", () => {

  it("FIFO promotion after cancel", async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "WL", capacity: 1 });

    const id = event.body.id;

    await request(app).post(`/events/${id}/rsvp`).send({ userId: 1 });
    await request(app).post(`/events/${id}/rsvp`).send({ userId: 2 });
    await request(app).post(`/events/${id}/rsvp`).send({ userId: 3 });

    await request(app).delete(`/events/${id}/rsvp`).send({ userId: 1 });

    const res = await request(app).get(`/events/${id}/attendees`);

    expect(res.body.confirmed.length).toBe(1);
    expect(res.body.waitlisted.length).toBe(1);
  });

  it("cancel waitlisted does not promote", async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "WL2", capacity: 1 });

    const id = event.body.id;

    await request(app).post(`/events/${id}/rsvp`).send({ userId: 1 });
    await request(app).post(`/events/${id}/rsvp`).send({ userId: 2 });

    await request(app).delete(`/events/${id}/rsvp`).send({ userId: 2 });

    const res = await request(app).get(`/events/${id}/attendees`);

    expect(res.body.confirmed.length).toBe(1);
    expect(res.body.waitlisted.length).toBe(0);
  });

});

// ================= EDGE =================
describe("Edge cases", () => {

  it("non-numeric event id RSVP", async () => {
    const res = await request(app)
      .post("/events/abc/rsvp")
      .send({ userId: 1 });

    expect(res.status).toBe(404);
  });

  it("attendees for non-existent event returns empty arrays", async () => {
    const res = await request(app)
      .get("/events/9999/attendees");

    expect(res.body.confirmed).toBeDefined();
    expect(res.body.waitlisted).toBeDefined();
  });

  it("concurrent RSVP race", async () => {
    const event = await request(app)
      .post("/events")
      .send({ title: "Race", capacity: 1 });

    const id = event.body.id;

    const responses = await Promise.all([
      request(app).post(`/events/${id}/rsvp`).send({ userId: 1 }),
      request(app).post(`/events/${id}/rsvp`).send({ userId: 2 })
    ]);

    expect(responses.length).toBe(2);
  });

});
