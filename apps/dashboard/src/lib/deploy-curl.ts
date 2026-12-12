/** Public Deploy API from /api/me. A canvas URL can be on a tenant host.
 * For older servers keep the API variable explicit. Never copy a key as code. */
export function deployCurl({
  apiBaseUrl,
  id,
  keyVariable = "CANVAS_KEY",
}: {
  apiBaseUrl?: string;
  id: string;
  keyVariable?: "CANVAS_KEY" | "CANVAS_DROP_KEY";
}): string {
  const base = apiBaseUrl?.replace(/\/$/, "").replace(/[`"$\\]/g, "\\$&") || "$CANVAS_API";
  return `${apiBaseUrl ? "" : "# Set CANVAS_API to your Deploy API base URL first.\n"}# Publish static files from site.zip. Set ${keyVariable} from your secret store.
# Configure any SDK capabilities separately in the Backend tab.
curl -fsS -X PUT "${base}/v1/canvases/${id}/deploy" \\
  -H "Authorization: Bearer $${keyVariable}" \\
  --data-binary @site.zip`;
}
