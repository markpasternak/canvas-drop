// A tab-local view preference. Never retain file bodies, tokens, form values or undo history.
export interface Cursor {
  anchor: number;
  top: number;
  offset?: number;
}
type View = { path?: string; split?: boolean; site?: boolean; cursors: Map<string, Cursor> };
const views = new Map<string, View>();
export function workspaceFor(userId: string | undefined, canvasId: string): View {
  const key = JSON.stringify([userId, canvasId]);
  const saved = views.get(key);
  if (saved) return saved;
  const view = { cursors: new Map<string, Cursor>() };
  if (userId) {
    if (views.size >= 20) {
      const oldest = views.keys().next().value;
      if (oldest) views.delete(oldest);
    }
    views.set(key, view);
  }
  return view;
}
export function clearWorkspace(userId: string | undefined, canvasId: string) {
  views.delete(JSON.stringify([userId, canvasId]));
}
