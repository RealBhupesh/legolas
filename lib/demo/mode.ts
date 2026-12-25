/**
 * DEMO_MODE=open: sample data and one shared sign-in, for trying the app on your own machine.
 * DEMO_MODE=readonly: the same with every change refused, for a public demo.
 */
export const DEMO_USER = "demo";
export function demoMode(): "open" | "readonly" | null {
  const v = process.env.DEMO_MODE;
  return !v ? null : v === "open" ? "open" : "readonly";
}
