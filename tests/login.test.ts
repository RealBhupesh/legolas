import { beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Db } from "@/lib/db";
import { createUser } from "@/lib/users";
import { POST } from "@/app/api/login/route";
import { memoryDb } from "./fixtures/db";

let db: Db;
vi.mock("@/lib/db", async (original) => ({ ...(await original<object>()), getDb: async () => db }));

const password = "correct-horse-battery";
const signIn = async (email: string, pw: string) =>
  (await POST(new NextRequest("http://localhost/api/login", { method: "POST", body: JSON.stringify({ email, password: pw }) }))).status;

beforeAll(async () => {
  vi.stubEnv("SESSION_SECRET", "x".repeat(32));
  db = await memoryDb();
  await createUser(db, { email: "a@x.co", name: "", role: "admin", password });
  await createUser(db, { email: "b@x.co", name: "", role: "member", password });
});

it("refuses sign-in for an email after 10 wrong passwords, even with the right one, and leaves others alone", async () => {
  const guesses = await Promise.all(Array.from({ length: 12 }, () => signIn("a@x.co", "wrong")));
  expect(guesses.filter((s) => s === 401)).toHaveLength(10);
  expect(guesses.filter((s) => s === 429)).toHaveLength(2);
  expect(await signIn("a@x.co", password)).toBe(429);
  expect(await signIn("b@x.co", password)).toBe(200);
});
