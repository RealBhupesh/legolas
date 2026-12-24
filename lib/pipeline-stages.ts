/** Deal pipeline stages, in board order. Client-safe. */
export const STAGES = ["new", "researching", "contacted", "in_talks", "passed"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = {
  new: "New",
  researching: "Researching",
  contacted: "Contacted",
  in_talks: "In talks",
  passed: "Passed",
};
