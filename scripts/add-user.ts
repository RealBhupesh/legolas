import { parseArgs } from "node:util";
import { getDb } from "../lib/db";
import { audit, createUser, UserError, type Role } from "../lib/users";

/**
 * Add an account from the command line (for hosted setups, or when locked out):
 *   NEW_USER_PASSWORD='…' npm run user:add -- --email you@firm.com --role admin --name "Your Name"
 * The password comes from the environment so it never lands in shell history as an argument.
 * With the embedded database, stop the web server first (only one process can open it).
 */
const { values } = parseArgs({
  options: { email: { type: "string" }, role: { type: "string", default: "member" }, name: { type: "string", default: "" } },
});
const password = process.env.NEW_USER_PASSWORD ?? "";
if (!values.email || !password) {
  console.error('Usage: NEW_USER_PASSWORD=\'…\' npm run user:add -- --email you@firm.com [--role admin|member] [--name "Name"]');
  process.exit(1);
}
try {
  const db = await getDb();
  const user = await createUser(db, { email: values.email, name: values.name ?? "", role: values.role as Role, password });
  await audit(db, null, "user.create", { type: "user", id: user.id }, { email: user.email, role: user.role, via: "cli" });
  console.log(`Added ${user.email} (${user.role}).`);
  process.exit(0);
} catch (e) {
  console.error(e instanceof UserError ? e.message : e);
  process.exit(1);
}
