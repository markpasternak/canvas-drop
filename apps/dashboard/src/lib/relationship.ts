import type { SearchCanvas } from "./api.js";
export function relationshipLabel(item: SearchCanvas) {
  return (
    {
      owner: "Owner",
      editor: "Editor",
      direct: "Shared directly",
      team: "Via a team",
      organization: "Whole org",
      gallery: "Gallery",
    }[item.relationship] + (item.requiresPassword ? " · Password" : "")
  );
}
