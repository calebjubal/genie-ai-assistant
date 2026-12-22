/** Accounts, passwords and access tokens. */
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { accessTokens, carts, users } from "@/db/schema";
import type { Db } from "@/db/client";
import { record } from "./audit";
import { loadUser, withUserLock, type Ctx, type User } from "./context";
import type { SignupInput } from "./inputs";
import { CITIES, unverifiedAllergens, type Diet } from "./profile";
import { ok, refuse, type Result } from "./result";

const DAY = 24 * 60 * 60 * 1000;
/**
 * web: the browser session cookie. mcp: created by a user for an assistant.
 * eval: created by the test endpoint. Kept apart so that a token given to an
 * assistant cannot be used as a login.
 */
export type TokenKind = "web" | "mcp" | "eval";
const LIFETIME: Record<TokenKind, number> = { web: 7 * DAY, mcp: 30 * DAY, eval: 30 * DAY };

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const derive = (password: string, salt: Buffer) => new Promise<Buffer>((resolve, reject) => {
  scrypt(password.normalize("NFKC"), salt, 32, SCRYPT, (error, key) => (error ? reject(error) : resolve(key)));
});

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64url")}.${(await derive(password, salt)).toString("base64url")}`;
}
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(".").map((part) => Buffer.from(part, "base64url"));
  return timingSafeEqual(await derive(password, salt!), key!);
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function issueToken(db: Db, userId: string, kind: TokenKind, now: Date) {
  const token = `twg_${randomBytes(32).toString("base64url")}`;
  const expiresAt = new Date(now.getTime() + LIFETIME[kind]);
  await db.insert(accessTokens).values({ userId, kind, tokenHash: hashToken(token), expiresAt });
  return { token, expiresAt };
}

export async function verifyToken(db: Db, token: string, kinds: TokenKind[], now: Date) {
  const [row] = await db.select({ userId: accessTokens.userId, expiresAt: accessTokens.expiresAt }).from(accessTokens)
    .where(and(eq(accessTokens.tokenHash, hashToken(token)), inArray(accessTokens.kind, kinds),
      isNull(accessTokens.revokedAt), gt(accessTokens.expiresAt, now)));
  return row ?? null;
}

export async function revokeToken(db: Db, token: string, now: Date) {
  await db.update(accessTokens).set({ revokedAt: now }).where(eq(accessTokens.tokenHash, hashToken(token)));
}

/**
 * Cuts off every connected assistant at once, without logging the user out.
 * Why: a user who sees an assistant misbehave needs one action that stops it.
 */
export async function revokeAssistants(ctx: Ctx) {
  const rows = await ctx.db.update(accessTokens).set({ revokedAt: ctx.now() })
    .where(and(eq(accessTokens.userId, ctx.userId), inArray(accessTokens.kind, ["mcp", "eval"]), isNull(accessTokens.revokedAt)))
    .returning({ id: accessTokens.id });
  return ok({ revoked: rows.length });
}

interface NewUser {
  name: string; diet: Diet; city: string; allergens: string[]; budget?: number | null;
  address?: string; email?: string; passwordHash?: string;
}

export function createUser(db: Db, input: NewUser): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [user] = await tx.insert(users).values({
      name: input.name, diet: input.diet, city: input.city, allergens: input.allergens,
      address: input.address ?? `City centre, ${input.city}`, ...CITIES[input.city]!,
      defaultBudget: input.budget ?? null, email: input.email, passwordHash: input.passwordHash,
    }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
    if (!user) return null;
    // Every user has a cart row from the start, because it is also their lock.
    await tx.insert(carts).values({ userId: user.id, avoidAllergens: [] });
    return user.id;
  });
}

export async function signUp(db: Db, input: SignupInput): Promise<Result<{ userId: string }>> {
  const { password, ...rest } = input;
  const userId = await createUser(db, { ...rest, passwordHash: await hashPassword(password) });
  return userId ? ok({ userId }) : refuse("EMAIL_TAKEN", "An account with this email already exists.", "Log in instead.");
}

let decoy: Promise<string> | undefined;

export async function logIn(db: Db, email: string, password: string): Promise<Result<{ userId: string }>> {
  const [user] = await db.select().from(users).where(eq(users.email, email));
  // Why: checking a password takes noticeable time. Doing the same work for an
  // unknown email hides which emails have accounts.
  const stored = user?.passwordHash ?? (await (decoy ??= hashPassword(randomBytes(16).toString("hex"))));
  const matches = await verifyPassword(password, stored);
  return user?.passwordHash && matches ? ok({ userId: user.id }) : refuse("LOGIN_FAILED", "Wrong email or password.");
}

const describeProfile = (user: User) => ({
  name: user.name, email: user.email, diet: user.diet, allergens: user.allergens,
  unverified_allergens: unverifiedAllergens(user.allergens), city: user.city, address: user.address, budget: user.defaultBudget,
});
export type ProfileView = ReturnType<typeof describeProfile>;

export const getProfile = async (ctx: Ctx) => ok(describeProfile(await loadUser(ctx.db, ctx.userId)));

export type ProfilePatch = Partial<Pick<NewUser, "name" | "diet" | "city" | "allergens" | "budget" | "address">>;

/**
 * Only the web app can call this. No MCP tool changes a profile.
 * Why (M5): if a model could edit the diet, allergens or address, injected text
 * could ask it to, and every other guardrail would follow the new values.
 */
export function updateProfile(ctx: Ctx, patch: ProfilePatch): Promise<Result<ProfileView>> {
  return withUserLock(ctx, async (tx) => {
    const { budget, ...rest } = patch;
    const current = await loadUser(tx, ctx.userId);
    const moved = patch.city !== undefined && patch.city !== current.city;
    const change = {
      ...rest,
      ...(budget !== undefined && { defaultBudget: budget }),
      ...(moved && { ...CITIES[patch.city!]!, address: patch.address ?? `City centre, ${patch.city}` }),
    };
    if (Object.keys(change).length) await tx.update(users).set(change).where(eq(users.id, ctx.userId));
    const result = ok(describeProfile(await loadUser(tx, ctx.userId)));
    // Field names only. The audit log does not need a copy of someone's address.
    await record(tx, ctx, "update_profile", result, { changed: Object.keys(patch).sort() });
    return result;
  });
}
