import { AIRequestSchema, DAILY_AI_LIMIT, ONBOARDING_AI_LIMIT, offlineAnswer, shapeOutput, type AIKind, type AIQuota, type AIResponse } from "./ai";

/** What the /api/ai route needs from the outside world. Real versions live in the route; tests pass fakes. */
export interface AIDeps {
  /** The signed-in user's id for a Supabase access token, or null if it isn't valid. Throws when that couldn't be checked. */
  verifyUser(token: string): Promise<string | null>;
  /**
   * True once this user is past setup: the server has already recorded a
   * daily-phase call for them, or they have a finished setup or any goals.
   * Users can write the last two, but that only moves them from the
   * 40-call setup allowance to the daily one; the daily-phase record, which
   * only the server writes, keeps them there.
   */
  pastSetup(userId: string): Promise<boolean>;
  /** All AI calls this user ever made (plus any kept from a deleted account with the same email), or only daily-phase calls since `since`. */
  countCalls(userId: string, since?: { phase: "daily"; since: string }): Promise<number>;
  /**
   * Records a call before the model is asked, in one locked step with the count,
   * so parallel requests can't all pass the limit. Returns the record's id, or
   * null when no calls are left.
   */
  reserve(entry: { user_id: string; kind: AIKind; phase: AIQuota["phase"]; limit: number; since: string | null }): Promise<string | null>;
  /** Fills in the model and tokens on a reserved call. */
  finish(id: string, result: { model: string; input_tokens: number; output_tokens: number }): Promise<void>;
  /** Removes a reserved call that was never charged, so it doesn't use up the allowance. */
  release(id: string): Promise<void>;
  /** Notes that the person got an error or general suggestions instead of an AI answer, to measure how often that happens. `ref` keeps repeats from counting twice. */
  recordFallback(userId: string, ref: string, reason: "error" | "declined" | "unreadable" | "no_key"): Promise<void>;
  /** Calls the model. `output` is null when it declined or ran out of room. Throws on API errors: UnchargedError when the call should be given back, anything else when it still counts. */
  callModel(req: ReturnType<typeof AIRequestSchema.parse>): Promise<{ output: unknown | null; model: string; input_tokens: number; output_tokens: number }>;
  /** False when ANTHROPIC_API_KEY is missing. */
  modelReady: boolean;
  now?(): Date;
}

/** The model API was overloaded, rate limited or failing, so the call cost nothing. */
export class UnchargedError extends Error {}

type Body = ((AIResponse & { note?: string }) | { error: string }) & { quota?: AIQuota };
export type AIResult = { status: number; body: Body };

const OFFLINE_NOTE = "AI help isn't available right now, so these are general starting points. Change them to fit you.";
const DAY_MS = 24 * 60 * 60 * 1000;

type Refusal = { status: number; body: { error: string } };

/** The signed-in user's id, or the response to send instead. */
async function userFrom(request: Request, deps: AIDeps): Promise<string | Refusal> {
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  try {
    return (token && (await deps.verifyUser(token))) || { status: 401, body: { error: "Sign in to use AI help." } };
  } catch (e) {
    console.error("Couldn't check who is signed in", e instanceof Error ? e.message : e);
    return { status: 503, body: { error: "Couldn't check your sign-in right now. Try again in a minute, or fill this in by hand." } };
  }
}

/**
 * 40 calls in total while setting up the first year, then 10 per 24 hours.
 * Each call is recorded with its phase, and the daily limit counts only
 * daily-phase calls, so calls made during setup don't use up the first day.
 * Nothing here depends on a time the user can write.
 */
export async function quotaFor(userId: string, deps: AIDeps): Promise<AIQuota & { since: string | null }> {
  if (!(await deps.pastSetup(userId))) {
    const used = await deps.countCalls(userId);
    return { phase: "onboarding", limit: ONBOARDING_AI_LIMIT, remaining: Math.max(0, ONBOARDING_AI_LIMIT - used), since: null };
  }
  const dayAgo = new Date((deps.now?.() ?? new Date()).getTime() - DAY_MS).toISOString();
  const used = await deps.countCalls(userId, { phase: "daily", since: dayAgo });
  return { phase: "daily", limit: DAILY_AI_LIMIT, remaining: Math.max(0, DAILY_AI_LIMIT - used), since: dayAgo };
}

const publicQuota = ({ phase, limit, remaining }: AIQuota): AIQuota => ({ phase, limit, remaining });

/** GET /api/ai: how many AI helps the signed-in user has left. */
export async function handleQuota(request: Request, deps: AIDeps): Promise<{ status: number; body: { quota: AIQuota } | { error: string } }> {
  const userId = await userFrom(request, deps);
  if (typeof userId !== "string") return userId;
  try {
    return { status: 200, body: { quota: publicQuota(await quotaFor(userId, deps)) } };
  } catch {
    return { status: 503, body: { error: "Couldn't check your AI helps right now." } };
  }
}

export async function handleAI(request: Request, deps: AIDeps): Promise<AIResult> {
  const userId = await userFrom(request, deps);
  if (typeof userId !== "string") return userId;

  const parsed = AIRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return { status: 400, body: { error: "That request didn't look right. Try again, or fill this in by hand." } };
  const req = parsed.data;

  // Only for measuring, so a failure here never affects the answer.
  const fellBack = (ref: string, reason: Parameters<AIDeps["recordFallback"]>[2]) =>
    deps.recordFallback(userId, ref, reason).catch((e) => console.error("Couldn't record an AI fallback", e instanceof Error ? e.message : e));

  if (!deps.modelReady) {
    // There's no call to refer to, so this counts once a day per person.
    await fellBack((deps.now?.() ?? new Date()).toISOString().slice(0, 10), "no_key");
    return { status: 200, body: { ...offlineAnswer(req), note: OFFLINE_NOTE } };
  }

  // The limit is checked here, on the server, and the call is recorded before the
  // model is asked. If either step fails, no model call is made.
  const unavailable: AIResult = { status: 503, body: { error: "AI help isn't available right now. Fill this in by hand, or try again later." } };
  let quota: AIQuota;
  let callId: string | null;
  try {
    const full = await quotaFor(userId, deps);
    quota = publicQuota(full);
    callId = full.remaining > 0 ? await deps.reserve({ user_id: userId, kind: req.kind, phase: full.phase, limit: full.limit, since: full.since }) : null;
  } catch (e) {
    console.error("Couldn't check or record AI usage", e instanceof Error ? e.message : e);
    return unavailable;
  }
  if (!callId) {
    const error = quota.phase === "onboarding" ? "You've used the AI help for setup. Fill in the rest by hand; you'll get more AI help each day once your year is set up." : "You've used today's AI help. Fill this in by hand, or try again tomorrow.";
    return { status: 429, body: { error, quota: { ...quota, remaining: 0 } } };
  }

  // The call already counts unless it's released below; this only fills in the model and tokens for cost tracking.
  const record = (model: string, input_tokens: number, output_tokens: number) =>
    deps.finish(callId, { model, input_tokens, output_tokens }).catch((e) => console.error("Couldn't record AI usage", e));
  const after = { ...quota, remaining: Math.max(0, quota.remaining - 1) };

  let result: Awaited<ReturnType<AIDeps["callModel"]>>;
  try {
    result = await deps.callModel(req);
  } catch (e) {
    console.error("AI call failed", e instanceof Error ? e.message : e);
    // A call that failed on the API's side cost nothing, so it's given back. One that timed
    // out may have been charged, so it still counts, as does one that can't be given back.
    const released =
      e instanceof UnchargedError &&
      (await deps.release(callId).then(
        () => true,
        (err) => (console.error("Couldn't give back an AI call", err instanceof Error ? err.message : err), false),
      ));
    await Promise.all([released ? null : record("error", 0, 0), fellBack(callId, "error")]);
    return { status: 502, body: { error: "AI help isn't responding right now. Try again in a minute, or fill this in by hand.", quota: released ? quota : after } };
  }
  await record(result.model, result.input_tokens, result.output_tokens);
  if (result.output == null) {
    await fellBack(callId, "declined");
    return { status: 200, body: { ...offlineAnswer(req), note: OFFLINE_NOTE, quota: after } };
  }
  try {
    return { status: 200, body: { ...shapeOutput(req, result.output), quota: after } };
  } catch {
    await fellBack(callId, "unreadable");
    return { status: 200, body: { ...offlineAnswer(req), note: OFFLINE_NOTE, quota: after } };
  }
}
