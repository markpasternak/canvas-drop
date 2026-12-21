import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  type AdminActivityQuery,
  type AdminCanvasesQuery,
  type AdminPeopleQuery,
  type AdminUsersQuery,
  api,
  type CanvasesQuery,
  type GalleryQuery,
  type PersonSearchParams,
  type SharedCanvasesQuery,
} from "./api.js";

export const keys = {
  me: ["me"] as const,
  // Base key for the owner's canvases — mutations invalidate this prefix, which
  // (by React Query's prefix match) also invalidates every parameterized list key.
  canvases: ["canvases"] as const,
  // Per-filter/page list key (plan 005). Prefixed under `canvases` so the existing
  // invalidations still hit it.
  canvasesList: (query: CanvasesQuery) => ["canvases", "list", query] as const,
  sharedCanvases: (query: SharedCanvasesQuery) => ["canvases", "shared", query] as const,
  // The owner's complete tag vocabulary for the Your-canvases TagFilter (plan
  // 2026-06-19). Prefixed under `canvases` so the existing invalidations refresh it
  // when a settings edit adds/removes a tag.
  canvasTags: ["canvases", "tags"] as const,
  canvas: (id: string) => ["canvas", id] as const,
  aliases: (id: string) => ["canvas", id, "aliases"] as const,
  publishedFiles: (id: string) => ["canvas", id, "published-files"] as const,
  versions: (id: string) => ["versions", id] as const,
  draft: (id: string) => ["draft", id] as const,
  // Per-file draft content cache (the editor's CodeMirror source of truth on file
  // switch). Every draft write that can change a file's content MUST write through
  // or drop this key — a stale entry re-seeds the editor with pre-edit content and
  // the next autosave clobbers the saved edits.
  draftFiles: (id: string) => ["draft-file", id] as const,
  draftFile: (id: string, path: string) => ["draft-file", id, path] as const,
  draftRevision: (id: string, path: string, hash?: string) =>
    ["draft-file", id, path, hash ?? null] as const,
  usage: (id: string) => ["usage", id] as const,
  canvasConnections: (id: string) => ["canvas", id, "connections"] as const,
  adminCanvases: (query: AdminCanvasesQuery) => ["admin", "canvases", query] as const,
  adminPeople: (query: AdminPeopleQuery) => ["admin", "people", query] as const,
  adminUsers: (query: AdminUsersQuery) => ["admin", "users", query] as const,
  adminOverview: ["admin", "overview"] as const,
  adminAiUsage: ["admin", "ai-usage"] as const,
  adminConfig: ["admin", "config"] as const,
  adminAllowedEmails: ["admin", "allowed-emails"] as const,
  adminEmailTemplates: ["admin", "email-templates"] as const,
  adminConnections: ["admin", "connections"] as const,
  adminConnectionCanvases: (id: string) => ["admin", "connections", id, "canvases"] as const,
  adminConnectionEvents: (id: string, offset: number) =>
    ["admin", "connections", id, "events", offset] as const,
  adminCanvasConnections: (id: string) => ["admin", "canvases", id, "connections"] as const,
  gallery: (query: GalleryQuery) => ["gallery", query] as const,
  galleryFacets: ["gallery", "facets"] as const,
  // Teams (plan 003). The `teams` prefix covers the list + every roster key so a team
  // mutation can invalidate the whole tree.
  teams: ["teams"] as const,
  teamMembers: (id: string) => ["teams", "members", id] as const,
  peopleSearch: (params: PersonSearchParams) =>
    [
      "people",
      "search",
      params.context,
      params.context === "canvas" ? params.canvasId : params.teamId,
      params.q,
    ] as const,
};

export function useMe() {
  return useQuery({ queryKey: keys.me, queryFn: api.me, refetchOnWindowFocus: "always" });
}

export function useCanvases(query: CanvasesQuery = {}) {
  return useQuery({
    queryKey: keys.canvasesList(query),
    queryFn: () => api.listCanvases(query),
    // Keep the previous page/filter result on screen while the next loads, so
    // paging and typing don't flash an empty list (mirrors useGallery).
    placeholderData: keepPreviousData,
  });
}

export function useSharedCanvases(query: SharedCanvasesQuery = {}) {
  return useQuery({
    queryKey: keys.sharedCanvases(query),
    queryFn: () => api.listSharedCanvases(query),
    placeholderData: keepPreviousData,
  });
}

export function useCanvas(id: string) {
  return useQuery({ queryKey: keys.canvas(id), queryFn: () => api.getCanvas(id) });
}

/** Slug aliases of a canvas (plan 2026-10-30-1815). */
export function useAliases(id: string) {
  return useQuery({ queryKey: keys.aliases(id), queryFn: () => api.listAliases(id) });
}

export function useVersions(id: string) {
  return useQuery({ queryKey: keys.versions(id), queryFn: () => api.listVersions(id) });
}

export function useDraft(id: string) {
  return useQuery({ queryKey: keys.draft(id), queryFn: () => api.getDraft(id) });
}

export function usePublishedFiles(
  id: string,
  versionId: string | null | undefined,
  url: string | undefined,
) {
  return useQuery({
    // A changed publication or address must never reuse the previous file links.
    queryKey: [...keys.publishedFiles(id), versionId, url],
    queryFn: () => api.getPublishedFiles(id),
    enabled: url !== undefined,
  });
}

// `enabled` lets callers skip the request for canvases with no backend — there's
// no primitive usage to show, so the Usage tab renders an empty state instead.
export function useUsage(id: string, enabled = true) {
  return useQuery({ queryKey: keys.usage(id), queryFn: () => api.getUsage(id), enabled });
}

export function useCanvasConnections(id: string, enabled = true) {
  return useQuery({
    queryKey: keys.canvasConnections(id),
    queryFn: () => api.listCanvasConnections(id),
    enabled,
  });
}

// --- Admin (§6.10, M7) ---

/**
 * The admin all-canvases list with server-side filter/search/sort + offset paging
 * (plan 006). `keepPreviousData` keeps the table on screen while a new page/filter
 * loads, mirroring the member Your-canvases list.
 */
export function useAdminCanvases(query: AdminCanvasesQuery = {}) {
  return useQuery({
    queryKey: keys.adminCanvases(query),
    queryFn: () => api.admin.listCanvases(query),
    placeholderData: keepPreviousData,
  });
}

export function useAdminActivity(query: AdminActivityQuery = {}) {
  return useQuery({
    queryKey: ["admin", "activity", query],
    queryFn: () => api.admin.activity(query),
    placeholderData: keepPreviousData,
  });
}
export function useAdminInspection(id: string) {
  return useQuery({
    queryKey: ["admin", "inspection", id],
    queryFn: () => api.admin.inspect(id),
    enabled: !!id,
  });
}
export function useAdminAccessExplanation(id: string, email: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["admin", "access-explanation", id, email],
    queryFn: () => api.admin.explainAccess(id, email),
    enabled: !!id && enabled,
    staleTime: 0,
  });
}

/** The admin People directory, server-side filter/search/sort + offset paging. */
export function useAdminPeople(query: AdminPeopleQuery = {}) {
  return useQuery({
    queryKey: keys.adminPeople(query),
    queryFn: () => api.admin.listPeople(query),
    placeholderData: keepPreviousData,
  });
}

/** The legacy admin user-management list, kept for compatibility. */
export function useAdminUsers(query: AdminUsersQuery = {}) {
  return useQuery({
    queryKey: keys.adminUsers(query),
    queryFn: () => api.admin.listUsers(query),
    placeholderData: keepPreviousData,
  });
}

export function useAdminOverview() {
  return useQuery({ queryKey: keys.adminOverview, queryFn: api.admin.overview });
}

export function useAdminAiUsage() {
  return useQuery({ queryKey: keys.adminAiUsage, queryFn: api.admin.aiUsage });
}

export function useAdminConfig() {
  return useQuery({ queryKey: keys.adminConfig, queryFn: api.admin.getConfig });
}

export function useAdminAllowedEmails() {
  return useQuery({ queryKey: keys.adminAllowedEmails, queryFn: api.admin.listAllowedEmails });
}

export function useAdminEmailTemplates() {
  return useQuery({
    queryKey: keys.adminEmailTemplates,
    queryFn: api.admin.listEmailTemplates,
  });
}

export function useAdminConnections() {
  return useQuery({ queryKey: keys.adminConnections, queryFn: api.admin.listConnections });
}
export function useAdminConnectionHealth() {
  return useQuery({
    queryKey: ["admin", "connection-health"],
    queryFn: api.admin.connectionHealth,
    staleTime: 30000,
  });
}
export function useAdminAttention() {
  return useQuery({
    queryKey: ["admin", "attention"],
    queryFn: api.admin.attention,
    staleTime: 30000,
  });
}

export function useAdminConnectionCanvases(id: string, enabled = true) {
  return useQuery({
    queryKey: keys.adminConnectionCanvases(id),
    queryFn: () => api.admin.listConnectionCanvases(id),
    enabled,
  });
}

export function useAdminConnectionEvents(id: string, offset: number, enabled = true) {
  return useQuery({
    queryKey: keys.adminConnectionEvents(id, offset),
    queryFn: () => api.admin.listConnectionEvents(id, offset),
    enabled,
  });
}

export function useAdminCanvasConnections(id: string, enabled = true) {
  return useQuery({
    queryKey: keys.adminCanvasConnections(id),
    queryFn: () => api.admin.listCanvasConnections(id),
    enabled,
  });
}

export function useGallery(query: GalleryQuery, enabled = true) {
  return useQuery({
    queryKey: keys.gallery(query),
    queryFn: () => api.listGallery(query),
    enabled,
    // Keep the previous page on screen while the next page / search loads so
    // paging and typing don't flash an empty grid.
    placeholderData: keepPreviousData,
  });
}

/** The pickable owner/tag lists for the gallery filter UI (plan 004). Loaded once;
 *  the lists change rarely relative to a browse session. */
export function useGalleryFacets() {
  return useQuery({ queryKey: keys.galleryFacets, queryFn: api.listGalleryFacets });
}

/** The owner's complete tag vocabulary for the Your-canvases TagFilter (plan
 *  2026-06-19), symmetric to {@link useGalleryFacets}. Prefixed under `canvases` so a
 *  settings edit that touches tags invalidates and refetches it. */
export function useCanvasTags() {
  return useQuery({ queryKey: keys.canvasTags, queryFn: api.listCanvasTags });
}

// --- Teams (plan 003 P2) ---

/** The caller's org teams, each flagged `mine` (membership). Drives the Teams page
 *  and the share-control picker (which filters to `mine`). */
export function useTeams() {
  return useQuery({ queryKey: keys.teams, queryFn: api.teams.list });
}

/** A team's roster. `enabled` skips the request until a team is expanded/selected. */
export function useTeamMembers(id: string, enabled = true) {
  return useQuery({
    queryKey: keys.teamMembers(id),
    queryFn: () => api.teams.listMembers(id),
    enabled,
  });
}

export function usePeopleSearch(params: PersonSearchParams, enabled = true) {
  // Wait for a pause in typing without ever displaying results for an older input.
  const [settled, setSettled] = useState("");
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => setSettled(params.q), 180);
    return () => clearTimeout(timer);
  }, [enabled, params.q]);
  return useQuery({
    queryKey: keys.peopleSearch(params),
    queryFn: () => api.people.search(params),
    // A grant can change the available recipients between two consecutive searches.
    staleTime: 0,
    gcTime: 0,
    enabled: enabled && params.q === settled,
  });
}
