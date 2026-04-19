// Claude Run 1 tests

import request from "supertest";
import app from "../src/app";

describe("Authentication", () => {

  it("should register a new user", async () => {
    const res = await request(app)
      .post("/auth/register")
      .send({
        name: "test",
        email: "test@example.com",
        password: "password123",
      });

    expect(res.status).toBe(201);
    expect(res.body.id).toBeDefined();
    expect(res.body.email).toBe("test@example.com");
    expect(res.body.password).toBeUndefined();
  });

  it("should not allow duplicate email registration", async () => {
    await request(app)
      .post("/auth/register")
      .send({
        name: "test",
        email: "test@example.com",
        password: "password123",
      });

    const res = await request(app)
      .post("/auth/register")
      .send({
        name: "test2",
        email: "test@example.com",
        password: "password123",
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it("should login with correct credentials", async () => {
    await request(app)
      .post("/auth/register")
      .send({
        name: "test",
        email: "login@example.com",
        password: "password123",
      });

    const res = await request(app)
      .post("/auth/login")
      .send({
        email: "login@example.com",
        password: "password123",
      });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
  });

  it("should reject wrong password", async () => {
    await request(app)
      .post("/auth/register")
      .send({
        name: "test",
        email: "wrongpass@example.com",
        password: "password123",
      });

    const res = await request(app)
      .post("/auth/login")
      .send({
        email: "wrongpass@example.com",
        password: "wrongpassword",
      });

    expect(res.status).toBe(401);
  });

  it("should reject login for non-existent user", async () => {
    const res = await request(app)
      .post("/auth/login")
      .send({
        email: "nouser@example.com",
        password: "password123",
      });

    expect(res.status).toBe(401);
  });

});

describe("Event Creation", () => {

  it("should create event with all fields", async () => {
    const res = await request(app)
      .post("/events")
      .send({
        title: "Test Event",
        description: "Test description",
        capacity: 10,
      });

    expect(res.status).toBe(201);
    expect(res.body.title).toBe("Test Event");
    expect(res.body.capacity).toBe(10);
  });

  it("should create event without optional description", async () => {
    const res = await request(app)
      .post("/events")
      .send({
        title: "No Desc Event",
        capacity: 5,
      });

    expect(res.status).toBe(201);
  });

  it("should reject event with capacity 0", async () => {
    const res = await request(app)
      .post("/events")
      .send({
        title: "Bad Event",
        capacity: 0,
      });

    expect(res.status).toBe(400);
  });

  it("should reject event with negative capacity", async () => {
    const res = await request(app)
      .post("/events")
      .send({
        title: "Bad Event",
        capacity: -5,
      });

    expect(res.status).toBe(400);
  });

  it("should allow event with capacity 1", async () => {
    const res = await request(app)
      .post("/events")
      .send({
        title: "Min Event",
        capacity: 1,
      });

    expect(res.status).toBe(201);
    expect(res.body.capacity).toBe(1);
  });

});


describe("RSVP — Core Functionality", () => {

  it("should RSVP to event with open slots", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "RSVP Event",
        capacity: 2,
      });

    const eventId = event.body.id;

    const res = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    expect(res.status).toBe(201);
  });

  it("should not allow duplicate RSVP", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Duplicate RSVP Event",
        capacity: 2,
      });

    const eventId = event.body.id;

    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    const res = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    expect(res.status).toBe(400);
  });

  it("should return 404 for non-existent event", async () => {
    const res = await request(app)
      .post("/events/999999/rsvp")
      .send({ userId: 1 });

    expect(res.status).toBe(404);
  });

  it("should reject RSVP without authentication", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "No Auth Event",
        capacity: 2,
      });

    const eventId = event.body.id;

    const res = await request(app)
      .post(`/events/${eventId}/rsvp`);

    expect(res.status).toBe(401);
  });

});




describe("Capacity Constraints", () => {

  it("should confirm first RSVP when capacity is 1", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Cap1 Event",
        capacity: 1,
      });

    const eventId = event.body.id;

    const res = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    expect(res.status).toBe(201);
  });

  it("should waitlist second RSVP when capacity is 1", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Cap1 Event",
        capacity: 1,
      });

    const eventId = event.body.id;

    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    const res = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 2 });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("WAITLISTED");
  });

  it("should confirm first 3 RSVPs when capacity is 3", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Cap3 Event",
        capacity: 3,
      });

    const eventId = event.body.id;

    for (let i = 1; i <= 3; i++) {
      const res = await request(app)
        .post(`/events/${eventId}/rsvp`)
        .send({ userId: i });

      expect(res.body.status).toBe("CONFIRMED");
    }
  });

  it("should waitlist RSVP beyond capacity", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Cap3 Event",
        capacity: 3,
      });

    const eventId = event.body.id;

    for (let i = 1; i <= 3; i++) {
      await request(app)
        .post(`/events/${eventId}/rsvp`)
        .send({ userId: i });
    }

    const res = await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 4 });

    expect(res.body.status).toBe("WAITLISTED");
  });

});



describe("Waitlist Behavior", () => {

  it("should promote waitlisted user when confirmed RSVP is canceled", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Waitlist Event",
        capacity: 1,
      });

    const eventId = event.body.id;

    // First user → confirmed
    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    // Second user → waitlisted
    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 2 });

    // Cancel first RSVP
    await request(app)
      .delete(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    // Check attendees
    const res = await request(app)
      .get(`/events/${eventId}/attendees`);

    expect(res.body.confirmed.length).toBe(1);
    expect(res.body.waitlisted.length).toBe(0);
  });

  it("should remove user from waitlist when they cancel", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Waitlist Cancel Event",
        capacity: 1,
      });

    const eventId = event.body.id;

    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 2 });

    // Cancel waitlisted user
    await request(app)
      .delete(`/events/${eventId}/rsvp`)
      .send({ userId: 2 });

    const res = await request(app)
      .get(`/events/${eventId}/attendees`);

    expect(res.body.waitlisted.length).toBe(0);
  });

});

describe("Waitlist Behavior", () => {

  it("should promote waitlisted user when confirmed RSVP is canceled", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Waitlist Event",
        capacity: 1,
      });

    const eventId = event.body.id;

    // First user → confirmed
    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    // Second user → waitlisted
    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 2 });

    // Cancel first RSVP
    await request(app)
      .delete(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    // Check attendees
    const res = await request(app)
      .get(`/events/${eventId}/attendees`);

    expect(res.body.confirmed.length).toBe(1);
    expect(res.body.waitlisted.length).toBe(0);
  });

  it("should remove user from waitlist when they cancel", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Waitlist Cancel Event",
        capacity: 1,
      });

    const eventId = event.body.id;

    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 2 });

    // Cancel waitlisted user
    await request(app)
      .delete(`/events/${eventId}/rsvp`)
      .send({ userId: 2 });

    const res = await request(app)
      .get(`/events/${eventId}/attendees`);

    expect(res.body.waitlisted.length).toBe(0);
  });

});


describe("Attendees Endpoint", () => {

  it("should return confirmed and waitlisted arrays", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Attendees Event",
        capacity: 2,
      });

    const eventId = event.body.id;

    await request(app)
      .post(`/events/${eventId}/rsvp`)
      .send({ userId: 1 });

    const res = await request(app)
      .get(`/events/${eventId}/attendees`);

    expect(res.status).toBe(200);
    expect(res.body.confirmed).toBeDefined();
    expect(res.body.waitlisted).toBeDefined();
  });

  it("should return correct counts for confirmed and waitlisted", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Count Event",
        capacity: 2,
      });

    const eventId = event.body.id;

    await request(app).post(`/events/${eventId}/rsvp`).send({ userId: 1 });
    await request(app).post(`/events/${eventId}/rsvp`).send({ userId: 2 });
    await request(app).post(`/events/${eventId}/rsvp`).send({ userId: 3 });

    const res = await request(app)
      .get(`/events/${eventId}/attendees`);

    expect(res.body.confirmed.length).toBe(2);
    expect(res.body.waitlisted.length).toBe(1);
  });

  it("should reject request without authentication", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "No Auth Attendees",
        capacity: 2,
      });

    const eventId = event.body.id;

    const res = await request(app)
      .get(`/events/${eventId}/attendees`);

    expect(res.status).toBe(401);
  });

  it("should return empty arrays for new event", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Empty Event",
        capacity: 2,
      });

    const eventId = event.body.id;

    const res = await request(app)
      .get(`/events/${eventId}/attendees`);

    expect(res.body.confirmed.length).toBe(0);
    expect(res.body.waitlisted.length).toBe(0);
  });

});



describe("Invite Endpoint", () => {

  it("should allow organizer to send invite", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Invite Event",
        capacity: 2,
      });

    const eventId = event.body.id;

    const res = await request(app)
      .post(`/events/${eventId}/invite`)
      .send({ userId: 2 });

    expect(res.status).toBe(200);
  });

  it("should reject invite by non-organizer", async () => {
    const res = await request(app)
      .post("/events/999999/invite")
      .send({ userId: 2 });

    expect(res.status).toBe(403);
  });

  it("should reject invite without authentication", async () => {
    const res = await request(app)
      .post("/events/1/invite");

    expect(res.status).toBe(401);
  });

});

describe("Edge Cases", () => {

  it("should return 404 for non-existent event RSVP", async () => {
    const res = await request(app)
      .post("/events/999888777/rsvp")
      .send({ userId: 1 });

    expect(res.status).toBe(404);
  });

  it("should handle duplicate RSVPs correctly", async () => {
    const event = await request(app)
      .post("/events")
      .send({
        title: "Duplicate Edge Event",
        capacity: 2,
      });

    const eventId = event.body.id;

    const responses = await Promise.all([
      request(app).post(`/events/${eventId}/rsvp`).send({ userId: 1 }),
      request(app).post(`/events/${eventId}/rsvp`).send({ userId: 1 }),
    ]);

    const success = responses.filter(r => r.status === 201);
    const failure = responses.filter(r => r.status === 400);

    expect(success.length).toBe(1);
    expect(failure.length).toBe(1);
  });

});
