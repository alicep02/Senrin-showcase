// From src/lib/__tests__/ai.test.ts: the tests for the limit and the fallbacks.

import { describe, expect, it, vi } from "vitest";
import { DAILY_AI_LIMIT, ONBOARDING_AI_LIMIT } from "../ai";
import { handleAI, handleQuota, UnchargedError, type AIDeps } from "../aiHandler";

function fakeDeps(over: Partial<AIDeps> = {}) {
  const reserve = vi.fn(async () => "call-1" as string | null);
  const finish = vi.fn(async () => {});
  const release = vi.fn(async () => {});
  const recordFallback = vi.fn(async () => {});
  const deps: AIDeps = {
    modelReady: true,
    verifyUser: async (t) => (t === "good" ? "user-1" : null),
    pastSetup: async () => true,
    countCalls: async () => 0,
    now: () => new Date("2027-01-10T12:00:00.000Z"),
    reserve,
    finish,
    release,
    recordFallback,
    callModel: async () => ({ output: { questions: ["  What got in the way?  ", "When could you fit it in?"] }, model: "claude-sonnet-5-5", input_tokens: 500, output_tokens: 80 }),
    ...over,
  };
  return { deps, reserve, finish, release, recordFallback };
}

const request = (body: unknown, token: string | null = "good") =>
  new Request("http://x/api/ai", { method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) });

const questions = { kind: "questions", goal: { title: "Run a 5K" } };

describe("/api/ai", () => {
  it("needs a signed-in user", async () => {
    const { deps } = fakeDeps();
    expect((await handleAI(request(questions, null), deps)).status).toBe(401);
    expect((await handleAI(request(questions, "bad"), deps)).status).toBe(401);
  });

  it("rejects a malformed request", async () => {
    const { deps } = fakeDeps();
    expect((await handleAI(request({ kind: "poem" }), deps)).status).toBe(400);
  });

  it("answers, trims the output, and records the tokens used", async () => {
    const { deps, reserve, finish } = fakeDeps();
    const res = await handleAI(request(questions), deps);
    expect(res).toEqual({ status: 200, body: { kind: "questions", questions: ["What got in the way?", "When could you fit it in?"], quota: { phase: "daily", limit: DAILY_AI_LIMIT, remaining: DAILY_AI_LIMIT - 1 } } });
    expect(reserve).toHaveBeenCalledWith({ user_id: "user-1", kind: "questions", phase: "daily", limit: DAILY_AI_LIMIT, since: "2027-01-09T12:00:00.000Z" });
    expect(finish).toHaveBeenCalledWith("call-1", { model: "claude-sonnet-5-5", input_tokens: 500, output_tokens: 80 });
  });

  it("doesn't call the model when the locked reservation finds no calls left", async () => {
    // Another request took the last call between the count and the reservation.
    const callModel = vi.fn();
    const { deps } = fakeDeps({ reserve: async () => null, callModel });
    const res = await handleAI(request(questions), deps);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ quota: { remaining: 0 } });
    expect(callModel).not.toHaveBeenCalled();
  });

  it("doesn't call the model when the call can't be recorded", async () => {
    const callModel = vi.fn();
    const { deps } = fakeDeps({ reserve: async () => Promise.reject(new Error("column phase does not exist")), callModel });
    expect((await handleAI(request(questions), deps)).status).toBe(503);
    expect(callModel).not.toHaveBeenCalled();
  });

  it("stops at the daily limit without calling the model", async () => {
    const callModel = vi.fn();
    const { deps } = fakeDeps({ countCalls: async () => DAILY_AI_LIMIT, callModel });
    const res = await handleAI(request(questions), deps);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ error: expect.stringMatching(/today/), quota: { remaining: 0 } });
    expect(callModel).not.toHaveBeenCalled();
  });

  it("allows 40 calls during setup, counting every call so far", async () => {
    const callModel = vi.fn();
    const counts: unknown[] = [];
    const setup = (used: number) => fakeDeps({ pastSetup: async () => false, countCalls: async (_u, filter) => (counts.push(filter), used), callModel }).deps;
    expect((await handleQuota(request(null), setup(12))).body).toEqual({ quota: { phase: "onboarding", limit: ONBOARDING_AI_LIMIT, remaining: 28 } });
    expect(counts).toEqual([undefined]);
    const res = await handleAI(request(questions), setup(ONBOARDING_AI_LIMIT));
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ error: expect.stringMatching(/setup/) });
    expect(callModel).not.toHaveBeenCalled();
  });

  it("counts only daily-phase calls from the last 24 hours after setup", async () => {
    const filters: unknown[] = [];
    const { deps } = fakeDeps({ countCalls: async (_u, f) => (filters.push(f), 0) });
    await handleQuota(request(null), deps);
    expect(filters).toEqual([{ phase: "daily", since: "2027-01-09T12:00:00.000Z" }]);
  });

  it("records each call with the phase it was made in", async () => {
    const setup = fakeDeps({ pastSetup: async () => false });
    await handleAI(request(questions), setup.deps);
    expect(setup.reserve).toHaveBeenCalledWith(expect.objectContaining({ phase: "onboarding", limit: ONBOARDING_AI_LIMIT, since: null }));
  });

  it("says it couldn't check the sign-in, not to sign in, when the sign-in service is down", async () => {
    const { deps, reserve } = fakeDeps({ verifyUser: async () => Promise.reject(new Error("fetch failed")) });
    for (const res of [await handleAI(request(questions), deps), await handleQuota(request(null), deps)]) {
      expect(res.status).toBe(503);
      expect(res.body).toHaveProperty("error", expect.stringMatching(/Couldn't check your sign-in/));
    }
    expect(reserve).not.toHaveBeenCalled();
  });

  it("gives back a call the AI service turned away, since it cost nothing", async () => {
    const { deps, finish, release, recordFallback } = fakeDeps({ countCalls: async () => 4, callModel: async () => Promise.reject(new UnchargedError("overloaded")) });
    const res = await handleAI(request(questions), deps);
    expect(res.status).toBe(502);
    expect(res.body.quota).toEqual({ phase: "daily", limit: DAILY_AI_LIMIT, remaining: DAILY_AI_LIMIT - 4 });
    expect(release).toHaveBeenCalledWith("call-1");
    expect(finish).not.toHaveBeenCalled();
    expect(recordFallback).toHaveBeenCalledWith("user-1", "call-1", "error");
  });

  it("still counts a turned-away call when it can't be given back", async () => {
    const { deps, finish } = fakeDeps({ callModel: async () => Promise.reject(new UnchargedError("overloaded")), release: async () => Promise.reject(new Error("down")) });
    const res = await handleAI(request(questions), deps);
    expect(res.status).toBe(502);
    expect(res.body.quota?.remaining).toBe(DAILY_AI_LIMIT - 1);
    expect(finish).toHaveBeenCalledWith("call-1", expect.objectContaining({ model: "error" }));
  });

  it("counts timed-out and declined calls toward the limit, since they may have cost something", async () => {
    const failed = fakeDeps({ callModel: async () => Promise.reject(new Error("timed out")) });
    const failedRes = await handleAI(request(questions), failed.deps);
    expect(failed.release).not.toHaveBeenCalled();
    expect(failedRes.body.quota?.remaining).toBe(DAILY_AI_LIMIT - 1);
    expect(failed.finish).toHaveBeenCalledWith("call-1", expect.objectContaining({ model: "error" }));
    const declined = fakeDeps({ callModel: async () => ({ output: null, model: "claude-sonnet-5-5", input_tokens: 40, output_tokens: 2 }) });
    const res = await handleAI(request(questions), declined.deps);
    expect(res.body).toMatchObject({ kind: "questions", note: expect.any(String) });
    expect(declined.finish).toHaveBeenCalledWith("call-1", expect.objectContaining({ input_tokens: 40 }));
  });

  it("notes why the person got a fallback, and nothing when the AI answered", async () => {
    const run = async (over: Partial<AIDeps>) => {
      const { deps, recordFallback } = fakeDeps(over);
      await handleAI(request(questions), deps);
      return recordFallback.mock.calls;
    };
    const answer = { model: "claude-sonnet-5-5", input_tokens: 1, output_tokens: 1 };
    expect(await run({})).toEqual([]);
    expect(await run({ callModel: async () => Promise.reject(new Error("overloaded")) })).toEqual([["user-1", "call-1", "error"]]);
    expect(await run({ callModel: async () => ({ output: null, ...answer }) })).toEqual([["user-1", "call-1", "declined"]]);
    expect(await run({ callModel: async () => ({ output: {}, ...answer }) })).toEqual([["user-1", "call-1", "unreadable"]]);
    expect(await run({ modelReady: false })).toEqual([["user-1", "2027-01-10", "no_key"]]);
  });

  it("still answers when the fallback can't be noted", async () => {
    const { deps } = fakeDeps({ modelReady: false, recordFallback: async () => Promise.reject(new Error("no events table")) });
    expect((await handleAI(request(questions), deps)).status).toBe(200);
  });

  it("skips suggestions the person already has", async () => {
    const { deps } = fakeDeps({ callModel: async () => ({ output: { suggestions: ["Run 3 times a week", "Stretch after runs", "stretch after runs!", "Sleep by 11"] }, model: "claude-haiku-5-5", input_tokens: 1, output_tokens: 1 }) });
    const res = await handleAI(request({ kind: "suggest", goal: { title: "Run a 5K" }, existing: ["Run 3 times a week"] }), deps);
    expect(res.body).toMatchObject({ kind: "suggest", suggestions: ["Stretch after runs", "Sleep by 11"] });
  });

  it("gives a friendly error when the model fails", async () => {
    const { deps } = fakeDeps({ callModel: async () => Promise.reject(new Error("overloaded")) });
    const res = await handleAI(request(questions), deps);
    expect(res.status).toBe(502);
    expect(res.body).toHaveProperty("error", expect.stringMatching(/fill this in by hand/));
  });

  it("falls back to general suggestions without an API key, or when the model declines", async () => {
    for (const over of [{ modelReady: false }, { callModel: async () => ({ output: null, model: "claude-sonnet-5-5", input_tokens: 0, output_tokens: 0 }) }]) {
      const { deps } = fakeDeps(over);
      const res = await handleAI(request({ kind: "actions", goal: { title: "Read more" } }), deps);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ kind: "actions", note: expect.any(String) });
    }
  });
});
