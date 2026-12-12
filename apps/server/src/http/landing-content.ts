/** Shared by the homepage, social card renderer and public image descriptions. */
export const homepageHeadline = ["Share the tools", "you build with AI."] as const;
export const socialCaption =
  "Choose who can use or edit your app. Keep the same link with every update.";

/** The same example content appears in the welcome illustration and the seeded Roadmap Timeline app.
 * Dates are zero-based month offsets, with an exclusive end. */
export const roadmapMonths = ["Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const roadmapStreams = [
  ["Realtime v2", 0, 3, "#ea580c"],
  ["Mobile app", 1, 4, "#2563eb"],
  ["Billing revamp", 2, 5, "#7c3aed"],
  ["Search & AI", 3, 6, "#16a34a"],
  ["Compliance", 4, 6, "#0891b2"],
] as const;
