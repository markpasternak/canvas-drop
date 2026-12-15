import { ArrowRight, Code, FileHtml, FolderOpen, type Icon, Key } from "@phosphor-icons/react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  isStandaloneAsset,
  standaloneCandidate,
} from "../../../../packages/shared/src/canvas/draft-text.js";
import { Button } from "../components/Button.js";
import { CodeBox } from "../components/CodeBox.js";
import { CopyButton } from "../components/CopyButton.js";
import { CreatePreview, createDocumentPreview } from "../components/CreatePreview.js";
import { CreateSuccess, type PublishedCanvasResult } from "../components/CreateSuccess.js";
import {
  canvasRelativePaths,
  FileDropOrProgress,
  rawUploadPath,
} from "../components/DeployFiles.js";
import { Dialog } from "../components/Dialog.js";
import { DraftPreview } from "../components/DraftPreview.js";
import { Field, TextareaField } from "../components/Field.js";
import { UploadMediaPreview } from "../components/MediaPreview.js";
import { NativeSelect } from "../components/NativeSelect.js";
import { PublishReviewDialog } from "../components/PublishReviewDialog.js";
import { ReadError } from "../components/ReadError.js";
import { SlugField } from "../components/SlugField.js";
import { InlineNotice, PageHeader } from "../components/Surface.js";
import { Toggle } from "../components/Toggle.js";
import { ApiError, api, type DraftView } from "../lib/api.js";
import { DEFAULT_UPLOAD_ARCHIVE_LIMITS } from "../lib/canvas-archive.js";
import { cn } from "../lib/cn.js";
import {
  applyCreateAudience,
  type CreateAudienceChoice,
  type CreateAudienceState,
  defaultCreateAudience,
  resetAudienceForDestination,
} from "../lib/create-audience.js";
import {
  type CreateMethod,
  clearCreateRecovery,
  type PendingCreateDraft,
  readCreateRecovery,
  type SelectedUpload,
  writeCreateRecovery,
} from "../lib/create-recovery.js";
import { deployCurl } from "../lib/deploy-curl.js";
import {
  BATCH_BYTES,
  type ImportProgress,
  inspectFiles,
  readMarker,
  saveMarker,
  transferProject,
} from "../lib/draft-import.js";
import { draftUsesScripts, mediaKind } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import {
  checkLocalReferences,
  checkPaths,
  expandUpload,
  type ImportFile,
  inspectProject,
  scanProject,
} from "../lib/project-inspection.js";
import { confirmedHandoff } from "../lib/publish-handoff.js";
import { useMe } from "../lib/queries.js";
import type { SlugStatus } from "../lib/use-slug-availability.js";
import { useUnsavedChanges } from "../lib/use-unsaved-changes.js";

type Method = CreateMethod;
type MethodConfig = {
  id: Method;
  label: string;
  icon: Icon;
};

const METHODS = [
  {
    id: "paste",
    label: "Paste HTML",
    icon: FileHtml,
  },
  {
    id: "upload",
    label: "Upload files",
    icon: FolderOpen,
  },
  {
    id: "api",
    label: "Use the API",
    icon: Code,
  },
] satisfies [MethodConfig, ...MethodConfig[]];

export default function CreateCanvas() {
  const me = useMe();
  if (me.isPending)
    return (
      <p role="status" className="text-sm text-muted">
        Loading your workspace…
      </p>
    );
  if (me.isError && !me.data)
    return (
      <ReadError title="Couldn't load workspace information" onRetry={() => void me.refetch()} />
    );
  const account = me.data?.id;
  return <CreateCanvasForm key={account ?? "loading"} accountId={account} />;
}

function CreateCanvasForm({ accountId }: { accountId: string | undefined }) {
  const workspaceId = useId();
  const [recovered] = useState(() => readCreateRecovery(accountId));
  const search = useSearch({ strict: false }) as { method?: string };
  const navigate = useNavigate();

  const [resume, setResume] = useState(() => readMarker(accountId));
  const [transfer, setTransfer] = useState<ImportProgress | null>(null);
  const markerRef = useRef(resume);
  const activeHandle = useRef<string | null>(null);
  const requestedMethod =
    search.method === "workshop" || search.method === "folder" || search.method === "zip"
      ? "upload"
      : METHODS.find((m) => m.id === search.method)?.id;
  const returningToWork = !!(recovered?.html || recovered?.upload || recovered?.pending);
  const [method, setMethod] = useState<Method>(
    resume
      ? "upload"
      : requestedMethod && !returningToWork
        ? requestedMethod
        : (recovered?.method ?? "paste"),
  );
  const [title, setTitle] = useState(recovered?.title ?? "");
  const [titleEdited, setTitleEdited] = useState(recovered?.titleEdited ?? false);
  // Optional custom slug (plan 004). `slug` is the cosmetic-normalized value; `status`
  // gates submit — blocked when a slug is entered but not confirmed available.
  const meQuery = useMe();
  const me = meQuery.data;
  const busyRef = useRef(false);
  const [slug, setSlug] = useState<{ slug: string; status: SlugStatus }>({
    slug: recovered?.slug ?? "",
    status: "idle",
  });
  const slugBlocked = slug.slug !== "" && slug.status !== "available";
  // Home tenant for the new canvas (plan 002 U6). Personal (null) or one of the caller's
  // orgs. `undefined` = not explicitly chosen → fall back to the members-default-Org rule.
  // The server re-validates against the caller's membership regardless (never trusts this).
  const orgs = me?.orgs ?? [];
  const [workspace, setWorkspace] = useState<string | null | undefined>(recovered?.workspace);
  // Default selection: a member of exactly one org lands in it; everyone else is Personal.
  const homeOrgId = workspace === undefined ? (orgs.length === 1 ? orgs[0]?.id : null) : workspace;
  // Backend-group master switch chosen at create time (plan 006). Off by default;
  // changeable later in the canvas Backend tab.
  const [backendEnabled, setBackendEnabled] = useState(recovered?.backendEnabled ?? false);
  const [audience, setAudience] = useState(() =>
    recovered ? { ...recovered.audience, password: "" } : defaultCreateAudience(),
  );
  const [html, setHtml] = useState(recovered?.html ?? "");
  const [upload, setUpload] = useState<SelectedUpload | null>(recovered?.upload ?? null);
  const limits = me?.deployLimits ?? DEFAULT_UPLOAD_ARCHIVE_LIMITS;
  const resumable = me?.resumableUploads;
  const uploadLimits = useMemo(
    () =>
      resumable && globalThis.crypto?.subtle && upload?.kind !== "zip"
        ? { ...limits, maxFileBytes: resumable.maxFileBytes }
        : limits,
    [limits, resumable, upload?.kind],
  );
  const [folder, setFolder] = useState(recovered?.folder ?? "");
  const [pickedFile, setTarget] = useState(recovered?.target ?? "");
  const [allFiles, setAllFiles] = useState<ImportFile[] | null>(null);
  const [diagnostics, setDiagnostics] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    const preparation = new AbortController();
    setAllFiles(null);
    if (upload)
      void expandUpload(upload, uploadLimits, preparation.signal).then(
        (files) => {
          if (active) setAllFiles(files);
        },
        (e) => {
          if (active) setError(e.message);
        },
      );
    return () => {
      active = false;
      preparation.abort();
    };
  }, [uploadLimits, upload]);
  const project = useMemo(
    () => (allFiles ? inspectProject(allFiles, folder) : null),
    [allFiles, folder],
  );
  const candidate = method === "upload" && project ? standaloneCandidate(project.files) : undefined;
  const direct = candidate && isStandaloneAsset(candidate.path) ? candidate : undefined;
  const standalone = method === "upload" ? (project?.media ?? direct) : undefined;
  const target = method === "upload" ? (standalone?.path ?? pickedFile) : "";
  const media =
    (method === "upload" ? project?.media : undefined) ??
    (mediaKind(target) ? project?.files.find((file) => file.path === target) : undefined);
  const pathMode = me?.urlMode === "path";
  useEffect(() => {
    let active = true;
    setDiagnostics([]);
    if (project)
      void scanProject(project.files, pathMode).then(
        (issues) => {
          if (active) setDiagnostics(issues);
        },
        () => {
          if (active)
            setDiagnostics([
              "Some files could not be checked. Select your project again if the files moved.",
            ]);
        },
      );
    return () => {
      active = false;
    };
  }, [project, pathMode]);
  const pasteIssues = useMemo(
    () =>
      method === "paste"
        ? checkLocalReferences("index.html", html, new Set(["index.html"]), pathMode)
        : [],
    [html, method, pathMode],
  );
  const preview = useMemo(
    () => (method === "paste" ? createDocumentPreview(html) : null),
    [html, method],
  );
  const mediaTitle = standalone?.path
    .split("/")
    .pop()
    ?.replace(/\.[^.]+$/, "")
    .slice(0, 200);
  const canvasTitle = titleEdited ? title : (mediaTitle ?? preview?.title ?? "");
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(
    recovered?.pending ? "Your upload is unfinished. Retry to continue the saved draft." : null,
  );
  // Draft progress counts acknowledged files. A completed upload is still private.
  const [progress, setProgress] = useState<number | null>(null);
  const [resumeTime, setResumeTime] = useState<Date | null>(null);
  const uploadController = useRef<AbortController | null>(null);
  useEffect(() => () => uploadController.current?.abort(), []);

  const [revealed, setRevealed] = useState<PublishedCanvasResult | null>(null);
  const [apiResult, setApiResult] = useState<{ id: string; apiKey: string; url: string } | null>(
    null,
  );

  function fail(err: unknown) {
    busyRef.current = false;
    setError(
      err instanceof ApiError
        ? err.hint
        : err instanceof Error
          ? err.message
          : "Something went wrong. Try again.",
    );
    setBusy(false);
    setProgress(null);
  }

  const audienceBlocked =
    audience.choice === "public" && audience.requirePassword && audience.password.trim() === "";

  function validateAudience(): boolean {
    if (!audienceBlocked) return true;
    setError("Enter a password, or turn off Require password.");
    return false;
  }

  const [prepared, setPrepared] = useState<{
    canvas: PendingCreateDraft["canvas"];
    draft: DraftView;
  } | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const refreshRequest = useRef(0);
  const [previewFullscreen, setPreviewFullscreen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const completedRef = useRef(false);
  const pendingRef = useRef<PendingCreateDraft | null>(recovered?.pending ?? null);
  const hasInput = !!(
    html ||
    title ||
    slug.slug ||
    upload ||
    backendEnabled ||
    workspace !== undefined ||
    audience.choice !== "private"
  );
  const blocker = useUnsavedChanges({
    dirty: busy || (hasInput && !prepared && !revealed && !apiResult && !leaving),
    saveBeforeLeave: async () => completedRef.current,
  });
  useEffect(() => {
    // Successful completion replaces the preparation dialog. Resolve pending navigation too.
    if (completedRef.current && blocker.status === "blocked") blocker.reset?.();
  }, [blocker]);
  useEffect(() => {
    if (completedRef.current) return;
    writeCreateRecovery(accountId, {
      method,
      title,
      titleEdited,
      html,
      slug: slug.slug,
      workspace,
      backendEnabled,
      audience,
      upload,
      folder,
      target,
      pending: pendingRef.current,
    });
  });

  function discardInput() {
    if (search.method === "workshop") setMethod("upload");
    const handle = activeHandle.current;
    if (handle && pendingRef.current)
      void api
        .importDraft(pendingRef.current.canvas.id, { action: "cancel", uploadId: handle })
        .catch(() => {
          /* expires on the server */
        });
    activeHandle.current = null;
    markerRef.current = null;
    saveMarker(accountId, null);
    setResume(null);
    setTransfer(null);
    clearCreateRecovery();
    setTitle("");
    setTitleEdited(false);
    setHtml("");
    exampleRequest.current?.abort();
    setLoadingExample(false);
    setUpload(null);
    setFolder("");
    setTarget("");
    setSlug({ slug: "", status: "idle" });
    setFormKey((key) => key + 1);
    setWorkspace(undefined);
    setBackendEnabled(false);
    setAudience(defaultCreateAudience());
    setError(null);
    pendingRef.current = null;
  }

  const audienceLabel =
    audience.choice === "private"
      ? "Restricted · Only you can open it"
      : audience.choice === "workspace"
        ? `Everyone in ${orgs.find((org) => org.id === homeOrgId)?.name ?? "your workspace"}`
        : `Public link · Anyone with the link${audience.requirePassword ? " and password" : ""}`;

  async function stageDraft(files: Array<{ path: string; body: Blob }>) {
    if (
      busyRef.current ||
      meQuery.isPending ||
      meQuery.isError ||
      (slugBlocked && !pendingRef.current)
    )
      return;
    if (!files.length) {
      setError("Choose at least one usable canvas file.");
      return;
    }
    busyRef.current = true;
    const controller = new AbortController();
    uploadController.current = controller;
    const { signal } = controller;
    // Only replay reads and conditional file writes after an explicit throttle.
    // Never replay creation, an ambiguous network error, or a publish. A second
    // rejection of this same operation goes through normal manual recovery.
    async function withCooldown<T>(request: () => Promise<T>): Promise<T> {
      signal.throwIfAborted();
      try {
        return await request();
      } catch (err) {
        if (!(err instanceof ApiError) || !err.retryAfterSeconds) throw err;
        signal.throwIfAborted();
        const delay = err.retryAfterSeconds * 1000;
        setResumeTime(new Date(Date.now() + delay));
        try {
          await new Promise<void>((resolve, reject) => {
            const stop = () => {
              window.clearTimeout(timer);
              reject(new Error("Upload paused. Resume when you’re ready."));
            };
            const timer = window.setTimeout(() => {
              signal.removeEventListener("abort", stop);
              resolve();
            }, delay);
            signal.addEventListener("abort", stop, { once: true });
          });
        } finally {
          setResumeTime(null);
        }
        signal.throwIfAborted();
        return request();
      }
    }
    setBusy(true);
    setError(null);
    setProgress(Math.floor(((pendingRef.current?.next ?? 0) * 100) / files.length));
    try {
      const modern = method === "upload" && me?.draftImports && !!globalThis.crypto?.subtle;
      if ((resume || markerRef.current) && !modern)
        throw new Error("Resume this import on the original instance over HTTPS or localhost.");
      if (modern)
        setTransfer({
          phase: "Checking",
          count: 0,
          bytes: 0,
          total: files.reduce((sum, f) => sum + f.body.size, 0),
        });
      const checked = modern ? await inspectFiles(files, signal, setTransfer) : null;
      signal.throwIfAborted();
      if (checked && markerRef.current && checked.digest !== markerRef.current.digest)
        throw new Error(
          "The files don’t match the interrupted upload. Select the same folder and contents, or start a new draft.",
        );
      const retryId = resume?.id ?? pendingRef.current?.canvas.id;
      if (checked && retryId) {
        const canvas = await withCooldown(() => api.getCanvas(retryId));
        signal.throwIfAborted();
        if (
          canvas.role !== "owner" ||
          canvas.publicationState !== "draft" ||
          canvas.access !== "private"
        )
          throw new Error(
            "The canvas changed. Open the saved draft to review its current settings.",
          );
        setWorkspace(canvas.orgId);
        setTitle(canvas.title);
        setTitleEdited(true);
        pendingRef.current = {
          canvas: { ...canvas, apiKey: pendingRef.current?.canvas.apiKey },
          files,
          next: 0,
          uncertain: false,
        };
      }
      if (!pendingRef.current) {
        const canvas = await api.createCanvas({
          title: canvasTitle || undefined,
          backendEnabled,
          slug: slug.slug || undefined,
          orgId: homeOrgId,
        });
        pendingRef.current = { canvas, files, next: 0, uncertain: false };
      }
      const pending = pendingRef.current;
      let imported: DraftView | undefined;
      if (checked) {
        const remember = (marker: NonNullable<typeof resume>) => {
          markerRef.current = marker;
          saveMarker(accountId, marker);
        };
        const marker = markerRef.current ?? { id: pending.canvas.id, digest: checked.digest };
        remember(marker);
        imported = await transferProject(checked, marker, {
          signal,
          run: withCooldown,
          partThreshold: resumable ? Math.min(limits.maxFileBytes, BATCH_BYTES) : undefined,
          started: (updated, handle) => {
            remember(updated);
            activeHandle.current = handle;
          },
          update: (progress) => {
            pending.next = progress.count;
            setProgress(
              Math.floor(
                100 *
                  (progress.total
                    ? progress.bytes / progress.total
                    : progress.count / files.length),
              ),
            );
            setTransfer(progress);
          },
        });
      }
      if (!checked)
        for (; pending.next < pending.files.length; pending.next++) {
          const file = pending.files[pending.next];
          if (!file) continue;
          if (pending.uncertain) {
            const current = await withCooldown(() => api.getDraft(pending.canvas.id));
            const existing = current.files.find((entry) => entry.path === file.path);
            if (existing) {
              const hash = Array.from(
                new Uint8Array(
                  await crypto.subtle.digest("SHA-256", await file.body.arrayBuffer()),
                ),
                (byte) => byte.toString(16).padStart(2, "0"),
              ).join("");
              if (existing.hash !== hash)
                throw new Error(
                  `${file.path} changed in the saved draft. Open it to compare before replacing anything.`,
                );
              pending.uncertain = false;
              setProgress(Math.floor(((pending.next + 1) * 100) / pending.files.length));
              continue;
            }
          }
          pending.uncertain = true;
          await withCooldown(() =>
            api.uploadDraftFile(pending.canvas.id, file.path, file.body, "none"),
          );
          pending.uncertain = false;
          setProgress(Math.floor(((pending.next + 1) * 100) / pending.files.length));
        }
      const draft = imported ?? (await withCooldown(() => api.getDraft(pending.canvas.id)));
      signal.throwIfAborted();
      completedRef.current = true;
      clearCreateRecovery();
      saveMarker(accountId, null);
      if (method !== "upload") setTarget("");
      setPrepared({ canvas: pending.canvas, draft });
      busyRef.current = false;
      setBusy(false);
      setProgress(null);
    } catch (err) {
      fail(
        signal.aborted
          ? new Error("Upload paused. Retry to recheck the files already received.")
          : err,
      );
    } finally {
      uploadController.current = null;
    }
  }

  async function createPaste() {
    if (!html.trim()) return;
    try {
      await stageDraft(
        checkPaths([{ path: "index.html", body: new Blob([html], { type: "text/html" }) }], limits),
      );
    } catch (e) {
      fail(e);
    }
  }

  async function reviewDraft() {
    if (!prepared || busyRef.current || !validateAudience()) return;
    setError(null);
    setReviewOpen(true);
  }

  async function createApiOnly() {
    if (busyRef.current || meQuery.isPending || meQuery.isError) return;
    if (slugBlocked) {
      setError("Pick an available slug, or clear it for a random one.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const canvas = await api.createCanvas({
        title: canvasTitle || undefined,
        backendEnabled,
        slug: slug.slug || undefined,
        orgId: homeOrgId,
      });
      completedRef.current = true;
      clearCreateRecovery();
      setApiResult({ id: canvas.id, apiKey: canvas.apiKey, url: canvas.url });
      setBusy(false);
    } catch (err) {
      fail(err);
    }
  }

  function finish(id: string, deployed: boolean, shareFailed = false) {
    setLeaving(true);
    setRevealed(null);
    setApiResult(null);
    if (shareFailed) {
      navigate({
        to: "/canvases/$id/share",
        params: { id },
        search: target ? { file: target } : {},
      });
      return;
    }
    navigate({ to: "/canvases/$id", params: { id }, search: deployed ? { live: true } : {} });
  }

  const [loadingExample, setLoadingExample] = useState(false);
  const exampleRequest = useRef<AbortController | null>(null);
  useEffect(() => () => exampleRequest.current?.abort(), []);
  async function loadWorkshop() {
    if (!accountId || upload || html || pendingRef.current || busyRef.current || loadingExample)
      return;
    const controller = new AbortController();
    exampleRequest.current = controller;
    setLoadingExample(true);
    try {
      const response = await fetch("/examples/workshop-planner.zip", {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        redirect: "error",
      });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("application/zip"))
        throw new Error("Missing sample");
      const data = await response.blob();
      if (controller.signal.aborted || busyRef.current) return;
      exampleRequest.current = null;
      selectFiles([new File([data], "workshop-planner.zip", { type: "application/zip" })]);
      if (!title && !resume) {
        setTitle("Workshop planner");
        setTitleEdited(true);
      }
    } catch {
      if (!controller.signal.aborted)
        setError("Couldn’t load the example. Try again or choose your own files.");
    } finally {
      if (!controller.signal.aborted) setLoadingExample(false);
    }
  }
  function selectFiles(files: File[]) {
    if (busyRef.current) return;
    exampleRequest.current?.abort();
    setLoadingExample(false);
    setUpload(null);
    setFolder("");
    setTarget("");
    setAllFiles(null);
    setTransfer(null);
    setError(null);
    if (!files.length) return;
    const first = files[0];
    // A ZIP inside a selected folder is a downloadable asset, not a deploy archive.
    const archive =
      files.length === 1 &&
      first &&
      /\.zip$/i.test(first.name) &&
      !rawUploadPath(first).includes("/");
    if (archive && first.size === 0) {
      setError("This ZIP is empty. Choose a ZIP containing your site.");
      return;
    }
    const paths = canvasRelativePaths(files);
    if (new Set(paths).size !== paths.length) {
      setError("Two files have the same path. Choose files with unique paths.");
      return;
    }
    setUpload({ kind: archive ? "zip" : "folder", files, paths });
  }

  if (leaving) return <PageHeader title="Opening your canvas…" />;
  const blocked = slugBlocked || meQuery.isPending || meQuery.isError;
  if (revealed)
    return (
      <CreateSuccess
        result={revealed}
        onDone={() => finish(revealed.id, true, revealed.shareFailed)}
      />
    );
  if (apiResult)
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <PageHeader
          title="Your canvas is ready for the API"
          description="Save your key, then publish your first version."
        />
        <ApiSnippet
          apiBaseUrl={me?.apiBaseUrl}
          result={apiResult}
          onDone={() => finish(apiResult.id, false)}
        />
      </div>
    );

  async function refreshPreview() {
    if ((media || direct) && prepared) {
      const request = ++refreshRequest.current;
      try {
        const draft = await api.getDraft(prepared.canvas.id);
        if (request !== refreshRequest.current) return;
        if (!draft.files.some((f) => f.path === target)) {
          setError("This file is no longer in the draft. Continue editing to choose another file.");
          return;
        }
        setPrepared({ ...prepared, draft });
        setError(null);
      } catch {
        if (request === refreshRequest.current)
          setError("Couldn’t refresh the preview. Check the connection and try again.");
        return;
      }
    }
    setPreviewKey((key) => key + 1);
  }

  const preparedAsset =
    prepared?.draft.entry?.reason === "file"
      ? prepared.draft.files.find((f) => f.path === prepared.draft.entry?.path)
      : undefined;
  if (prepared)
    return (
      <div className="mx-auto max-w-6xl space-y-6">
        <PageHeader
          title="Your draft is ready"
          description="Saved to your canvases. Preview it, keep editing, or review before publishing."
        />
        {error && (
          <InlineNotice tone="danger" role="alert">
            {error}
          </InlineNotice>
        )}
        <div className="flex flex-wrap items-start justify-between gap-5 border-y border-border py-5">
          <dl className="grid min-w-0 gap-x-8 gap-y-3 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted">Destination</dt>
              <dd className="text-sm font-medium">
                {orgs.find((org) => org.id === homeOrgId)?.name ?? "Personal"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Content</dt>
              <dd className="text-sm">
                {prepared.draft.files.length} {prepared.draft.files.length === 1 ? "file" : "files"}{" "}
                ·{" "}
                <code className="[overflow-wrap:anywhere]">
                  {prepared.draft.entry?.path ?? (target || "No entry page")}
                </code>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Audience when published</dt>
              <dd className="text-sm">{audienceLabel}</dd>
            </div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() =>
                navigate({ to: "/canvases/$id/editor", params: { id: prepared.canvas.id } })
              }
            >
              Continue editing
            </Button>
            <Button loading={busy} onClick={() => void reviewDraft()}>
              Review and publish
            </Button>
          </div>
        </div>
        {audience.choice === "public" && audience.requirePassword && (
          <Field
            label="Password for publication"
            type="password"
            value={audience.password}
            onChange={(event) =>
              setAudience((current) => ({ ...current, password: event.target.value }))
            }
            autoComplete="new-password"
          />
        )}
        {preparedAsset ? (
          <Suspense fallback={<p>Loading file…</p>}>
            <StandaloneAsset
              key={previewKey}
              retry={previewKey}
              source={{ id: prepared.canvas.id, file: preparedAsset }}
            />
            <Button variant="ghost" size="sm" onClick={() => void refreshPreview()}>
              Refresh file
            </Button>
          </Suspense>
        ) : target && !prepared.draft.entry?.path && !media ? (
          <p className="text-sm break-all">
            The file link will open <code>{target}</code>. This project has no home page.
          </p>
        ) : (
          <div className="h-[min(60dvh,36rem)] min-h-72">
            <DraftPreview
              canvasId={prepared.canvas.id}
              target={target}
              refreshKey={previewKey}
              onRefresh={() => void refreshPreview()}
              fullscreen={previewFullscreen}
              onToggleFullscreen={() => setPreviewFullscreen((open) => !open)}
              draft={prepared.draft}
              pathMode={meQuery.data?.urlMode !== "subdomain"}
              usesScripts={draftUsesScripts(prepared.draft.files)}
            />
          </div>
        )}
        <p className="text-sm text-muted">
          Your draft stays unpublished until you confirm Publish. Signed-in backend features can
          only run after publication.
        </p>
        {reviewOpen && (
          <PublishReviewDialog
            canvasId={prepared.canvas.id}
            plannedAudience={audienceLabel}
            previewedMedia={
              media || direct ? prepared.draft.files.find((f) => f.path === target) : undefined
            }
            onClose={() => setReviewOpen(false)}
            selectedFile={target || undefined}
            onPublished={async (published) => {
              const outcome = await applyCreateAudience(
                prepared.canvas.id,
                audience,
                api.updateSettings,
              );
              const { url, action } = await confirmedHandoff(
                prepared.canvas.id,
                prepared.canvas.url,
                outcome.kind === "failed",
                audience.choice === "public"
                  ? "public_link"
                  : audience.choice === "workspace"
                    ? "whole_org"
                    : "private",
                target,
                published.versionId,
                audience.choice === "public" && audience.requirePassword,
              );
              setRevealed({
                id: prepared.canvas.id,
                url,
                action,
                file: target,
                apiKey: prepared.canvas.apiKey ?? "",
                audience:
                  action === "check"
                    ? "Sharing needs verification"
                    : action === "copy" && audience.choice === "private"
                      ? "Shared with people or teams on the access list"
                      : audienceLabel,
                shareFailed: action === "check",
              });
            }}
          />
        )}
      </div>
    );

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title="Create a canvas" className="border-b-0 pb-0" />
      {error && (
        <InlineNotice tone="danger" role="alert">
          {error}
          {pendingRef.current && (
            <p className="mt-2">
              {transfer
                ? "Staged files are attached only when the import finishes."
                : `Confirmed ${pendingRef.current.next} of ${pendingRef.current.files.length} files in the unpublished draft.`}{" "}
              Retry here or{" "}
              <a className="underline" href={`/canvases/${pendingRef.current.canvas.id}/editor`}>
                open the saved draft
              </a>{" "}
              to recover it.
            </p>
          )}
        </InlineNotice>
      )}
      {search.method === "workshop" &&
        returningToWork &&
        (html || upload) &&
        formKey === 0 &&
        !resume &&
        !pendingRef.current && (
          <p className="text-sm text-muted" role="status">
            You have an unfinished project here. Save it as a draft before trying the workshop, or
            choose Discard preparation below to start over.
          </p>
        )}
      {resume && !pendingRef.current && (
        <section
          aria-label="Interrupted import"
          className="space-y-2 border-b border-border pb-4 text-sm"
        >
          <p>
            Resume an interrupted import. Select the same project again. The original title,
            workspace and settings stay in place.
          </p>
          <a className="underline" href={`/canvases/${resume.id}/editor`}>
            Open the saved draft
          </a>
          <Button size="sm" variant="ghost" disabled={busy} onClick={discardInput}>
            Start a new draft
          </Button>
        </section>
      )}
      {transfer && (
        <section aria-label="Import progress" className="flex flex-wrap gap-3 items-center">
          <p role="status" className="min-w-0 text-sm break-words">
            {busy ? transfer.phase : "Interrupted"}
            {transfer.path && <span className="break-all"> {transfer.path}</span>} ·{" "}
            {transfer.count} of {pendingRef.current?.files.length ?? project?.files.length ?? 0}{" "}
            files {transfer.phase === "Checking" ? "checked" : "confirmed"} ·{" "}
            {formatBytes(transfer.bytes)} of {formatBytes(transfer.total)}
            {transfer.retryAt && (
              <span role="status">
                {" "}
                · Upload resumes at {new Date(transfer.retryAt).toLocaleTimeString()}
              </span>
            )}
            {transfer.reused ? ` · ${formatBytes(transfer.reused)} resumed` : ""}
          </p>
          {busy && !resumeTime && transfer.phase !== "Finishing" && (
            <Button variant="secondary" onClick={() => uploadController.current?.abort()}>
              Pause upload
            </Button>
          )}
          {!busy && pendingRef.current && (
            <Button variant="secondary" onClick={discardInput}>
              Cancel import and keep draft
            </Button>
          )}
        </section>
      )}
      {resumeTime && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm text-fg">
            {pendingRef.current && !transfer
              ? `Saved ${pendingRef.current.next} of ${pendingRef.current.files.length} files. `
              : ""}
            Waiting for the server’s request limit to reset. Upload resumes at{" "}
            {resumeTime.toLocaleTimeString()}.
          </p>
          <Button variant="secondary" onClick={() => uploadController.current?.abort()}>
            Pause upload
          </Button>
        </div>
      )}
      {meQuery.isError && (
        <InlineNotice tone="danger" role="alert">
          Workspace information couldn’t load.{" "}
          <button type="button" className="underline" onClick={() => meQuery.refetch()}>
            Try again
          </button>
        </InlineNotice>
      )}
      {pendingRef.current && !busy && (
        <Button onClick={() => pendingRef.current && void stageDraft(pendingRef.current.files)}>
          Retry draft upload
        </Button>
      )}
      <fieldset
        disabled={loadingExample || busy || !!pendingRef.current}
        className="min-w-0 space-y-7 border-0 p-0"
        aria-busy={busy || loadingExample}
      >
        <section aria-label="Creation method" className="space-y-5">
          <div className="grid grid-cols-3 gap-1 border-b border-border pb-2 sm:flex sm:flex-wrap">
            {METHODS.map((m) => {
              const MethodIcon = m.icon;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={loadingExample || (!!resume && m.id !== "upload")}
                  aria-pressed={method === m.id}
                  onClick={() => {
                    setMethod(m.id);
                    if (m.id === "api") setAudience(defaultCreateAudience());
                    setError(null);
                  }}
                  className={cn(
                    "inline-flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-md px-1 py-2 text-sm transition-colors duration-100 sm:px-4",
                    method === m.id
                      ? "bg-accent-subtle text-accent font-medium"
                      : "text-muted hover:bg-surface-sunken hover:text-fg",
                  )}
                >
                  <MethodIcon size={18} className="hidden sm:block" aria-hidden />
                  {m.label}
                </button>
              );
            })}
          </div>
          {method === "paste" && (
            <div className="grid gap-5 lg:grid-cols-2">
              <TextareaField
                label="HTML"
                mono
                rows={12}
                className="h-72 resize-y"
                value={html}
                onChange={(e) => setHtml(e.target.value)}
                placeholder={
                  "<!doctype html>\n<title>My first canvas</title>\n<h1>Hello, team.</h1>"
                }
              />
              <CreatePreview html={html} preview={preview} />
            </div>
          )}
          {method === "paste" && pasteIssues.length > 0 && (
            <div className="text-sm text-muted break-all">
              {pasteIssues.map((issue) => (
                <p key={issue}>{issue}</p>
              ))}
              <p>Upload files together if this page needs other assets.</p>
            </div>
          )}
          {method === "upload" && (
            <div className="space-y-4">
              <p className="text-sm text-muted">
                {direct
                  ? "Preview the file locally before saving your draft."
                  : standalone
                    ? "Check playback before saving this file to your draft."
                    : "Upload a site or a single file. You can play audio and video before saving a draft."}
              </p>
              {resumable && !upload && (
                <p className="text-xs text-muted">
                  Files up to {formatBytes(uploadLimits.maxFileBytes)} each ·{" "}
                  {formatBytes(limits.maxCanvasBytes)} total. Reselect the same files to resume an
                  interrupted upload.
                </p>
              )}
              {search.method === "workshop" && !pendingRef.current && !upload && !html && (
                <div className="space-y-2 border-l-2 border-accent pl-4">
                  <h2 className="text-card font-semibold">Workshop planner</h2>
                  <p className="text-sm text-muted">
                    {resume
                      ? "If you started with this example, load it again. The files must match the interrupted upload."
                      : "Try a seat calculator with three files. Choose Create draft to save a Restricted copy. Nothing is published."}
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={!accountId || busy || loadingExample}
                    loading={loadingExample}
                    onClick={() => void loadWorkshop()}
                  >
                    Load workshop files
                  </Button>
                </div>
              )}
              {(!standalone || busy) && (
                <FileDropOrProgress
                  draft
                  busy={busy}
                  pct={progress}
                  label="Drop files, a folder, or one ZIP here"
                  variant="folder"
                  onFiles={selectFiles}
                />
              )}
              {upload && (
                <section
                  aria-label="Selected files"
                  className="space-y-3 border-t border-border pt-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-medium">
                      {upload.kind === "zip"
                        ? "ZIP archive ready"
                        : `${upload.files.length} ${upload.files.length === 1 ? "file" : "files"} ready`}{" "}
                      <span className="font-normal text-muted">
                        · {formatBytes(upload.files.reduce((sum, file) => sum + file.size, 0))}
                      </span>
                    </p>
                    <Button
                      disabled={busy}
                      size="sm"
                      variant="ghost"
                      onClick={() => selectFiles([])}
                    >
                      Clear selection
                    </Button>
                  </div>
                  {upload.files.length === 1 &&
                    upload.files[0] &&
                    /\.zip$/i.test(upload.files[0].name) &&
                    !rawUploadPath(upload.files[0]).includes("/") && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span>
                          {upload.kind === "zip"
                            ? "Extract the site from this ZIP"
                            : "Keep the ZIP intact for download"}
                        </span>
                        <Button
                          disabled={busy}
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setFolder("");
                            setTarget("");
                            setAllFiles(null);
                            setTransfer(null);
                            setError(null);
                            setUpload({
                              ...upload,
                              kind: upload.kind === "zip" ? "folder" : "zip",
                            });
                          }}
                        >
                          {upload.kind === "zip" ? "Host ZIP as a file" : "Extract ZIP as a site"}
                        </Button>
                      </div>
                    )}
                  {project && (
                    <div className="space-y-2 text-sm" aria-live="polite">
                      {project.choices.length > 0 && (
                        <label htmlFor={`${workspaceId}-0`} className="block space-y-1">
                          Folder to import
                          <NativeSelect
                            id={`${workspaceId}-0`}
                            value={folder}
                            onChange={(event) => {
                              setTarget("");
                              setFolder(event.target.value);
                            }}
                          >
                            <option value="">All files</option>
                            {project.choices.map((dir) => (
                              <option key={dir} value={dir}>
                                {dir}
                              </option>
                            ))}
                          </NativeSelect>
                        </label>
                      )}
                      {project.entry?.includes("/") && (
                        <p className="text-sm break-all text-muted">
                          The home page opens at the root. Relative links inside {project.entry} may
                          break. Choose its folder to import the site from there.
                        </p>
                      )}
                      {project.source && (
                        <p className="text-warning">
                          This looks like source code. Canvas Drop serves static files and won’t run
                          a build. Select your built folder, such as dist or build, to leave out the
                          source.
                        </p>
                      )}
                      {direct && (
                        <Suspense fallback={<p>Loading file…</p>}>
                          <StandaloneAsset key={direct.path} source={direct} />
                        </Suspense>
                      )}
                      {media && <UploadMediaPreview file={media} />}
                      {standalone ? (
                        <p className="text-muted [overflow-wrap:anywhere]">
                          Opens <strong className="font-medium text-fg">{standalone.path}</strong>{" "}
                          directly.{project.files.length > 1 && " The chat definition is included."}
                        </p>
                      ) : (
                        <p className="break-all">
                          {project.files.length} {project.files.length === 1 ? "file" : "files"} ·{" "}
                          {project.total.toLocaleString()} bytes ·{" "}
                          {project.entry ? `Opens ${project.entry}` : "No unique home page"}
                        </p>
                      )}
                      {!project.entry && !standalone && (
                        <label htmlFor={`${workspaceId}-1`} className="block space-y-1">
                          Link directly to a file
                          <NativeSelect
                            id={`${workspaceId}-1`}
                            value={target}
                            onChange={(event) => setTarget(event.target.value)}
                          >
                            <option value="">Choose a file or add index.html</option>
                            {project.files.map((file) => (
                              <option key={file.path} value={file.path}>
                                {file.path}
                              </option>
                            ))}
                          </NativeSelect>
                        </label>
                      )}
                      {diagnostics.map((issue) => (
                        <p key={issue} className="break-all text-muted">
                          {issue}
                        </p>
                      ))}
                    </div>
                  )}
                  {(!standalone || (project?.files.length ?? 0) > 1) && (
                    <ul className="max-h-40 overflow-auto text-xs font-mono text-muted">
                      {(project ? project.files.map((f) => f.path) : upload.paths).map((path) => (
                        <li key={path} className="break-all py-1">
                          {path}
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-xs text-muted">
                    {busy || pendingRef.current
                      ? "Keep this tab open until your draft is ready."
                      : standalone
                        ? "This preview is local. Create a draft to upload the file."
                        : upload.kind === "zip"
                          ? "The archive will be checked and unpacked into an unpublished draft."
                          : "Files are staged here. Nothing has been uploaded yet."}
                  </p>
                </section>
              )}
            </div>
          )}
          {method === "api" && (
            <div className="space-y-1">
              <p className="text-sm font-semibold text-fg">Deploy from a script or agent</p>
              <p className="text-sm leading-relaxed text-muted">
                Create an empty canvas and save the key shown <strong>once</strong>. Running the
                deploy command publishes a live version.
              </p>
            </div>
          )}
        </section>
        {!resume && (
          <>
            <div className="grid gap-7 border-t border-border pt-6 lg:grid-cols-2">
              <div className="space-y-5">
                <Field
                  label="Title"
                  hint="optional"
                  value={canvasTitle}
                  onChange={(e) => {
                    setTitleEdited(true);
                    setTitle(e.target.value);
                  }}
                  placeholder="My prototype"
                  maxLength={200}
                />
                <label htmlFor={workspaceId} className="block space-y-1.5">
                  <span className="text-sm font-medium text-fg">Workspace</span>
                  <NativeSelect
                    id={workspaceId}
                    value={homeOrgId ?? ""}
                    onChange={(e) => {
                      setWorkspace(e.target.value === "" ? null : e.target.value);
                      setAudience(resetAudienceForDestination);
                    }}
                  >
                    <option value="">Personal</option>
                    {orgs.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </NativeSelect>
                  <span className="block text-xs text-muted">
                    You can change sharing later. The workspace is fixed after creation.
                  </span>
                </label>
              </div>
              {method === "api" ? (
                <ApiDeployPreview apiBaseUrl={me?.apiBaseUrl} />
              ) : (
                <CreateAudience
                  automaticPreview={me?.linkPreviewDefault === "automatic"}
                  workspaceName={orgs.find((org) => org.id === homeOrgId)?.name}
                  canPublishPublic={me?.canPublishPublic ?? false}
                  audience={audience}
                  onChoice={(choice) => setAudience({ ...defaultCreateAudience(), choice })}
                  onListed={(listed) => setAudience((current) => ({ ...current, listed }))}
                  onRequirePassword={(requirePassword) =>
                    setAudience((current) => ({
                      ...current,
                      requirePassword,
                      password: requirePassword ? current.password : "",
                    }))
                  }
                  onPassword={(password) => setAudience((current) => ({ ...current, password }))}
                />
              )}
            </div>
            <details className="space-y-5 border-t border-border pt-5">
              <summary className="cd-touch-target cursor-pointer text-sm font-medium text-fg">
                Optional settings
              </summary>
              <div className="grid gap-6 lg:grid-cols-2">
                <SlugField
                  key={formKey}
                  canvasId={pendingRef.current?.canvas.id}
                  initialValue={formKey === 0 ? recovered?.slug : ""}
                  instance={me ? { urlMode: me.urlMode, baseUrl: me.baseUrl } : undefined}
                  onResolved={setSlug}
                />
                <Toggle
                  label="Enable backend (optional)"
                  description="Add data, files, AI, and realtime. Off by default. You can change this later in Backend."
                  checked={backendEnabled}
                  onChange={setBackendEnabled}
                />
              </div>
            </details>
          </>
        )}
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-4 border-t border-border bg-canvas py-4">
          <Button
            onClick={
              method === "api"
                ? createApiOnly
                : method === "paste"
                  ? createPaste
                  : () => project && stageDraft(project.files)
            }
            loading={busy}
            disabled={
              blocked ||
              (method === "paste"
                ? !html.trim()
                : method === "upload"
                  ? !project?.files.length ||
                    !(project.entry || project.files.some((f) => f.path === target))
                  : false)
            }
          >
            {method === "api" ? (
              <>
                <Key size={16} aria-hidden />
                Create canvas
              </>
            ) : (
              <>
                {resume ? "Resume draft import" : "Create draft"}
                <ArrowRight size={16} aria-hidden />
              </>
            )}
          </Button>
          <p className="text-xs text-muted">
            Start another way:{" "}
            <a
              href="/gallery?templatable=true"
              target="_blank"
              rel="noreferrer"
              className="text-accent hover:underline"
            >
              find a template
            </a>{" "}
            ·{" "}
            <a
              href="/docs/agents/mcp"
              target="_blank"
              rel="noreferrer"
              className="text-accent hover:underline"
            >
              connect an agent
            </a>
          </p>
        </div>
      </fieldset>
      {hasInput && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
          <p>
            Preparation is kept while navigating this tab. Reloading requires reselecting files;
            passwords are cleared when you leave.
          </p>
          <Button variant="ghost" size="sm" disabled={busy} onClick={discardInput}>
            Discard preparation
          </Button>
        </div>
      )}
      <Dialog
        open={blocker.status === "blocked"}
        onClose={() => blocker.reset?.()}
        title="Leave this preparation?"
      >
        <p className="text-sm text-muted">
          Your title, HTML and selected files stay in this tab until you return. Passwords are
          cleared. Reloading or closing the tab loses this unsaved preparation.
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => blocker.reset?.()}>
            Keep preparing
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              discardInput();
              blocker.proceed?.();
            }}
          >
            Discard and leave
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setAudience((current) => ({ ...current, password: "" }));
              blocker.proceed?.();
            }}
          >
            Keep preparation and leave
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

function CreateAudience({
  automaticPreview,
  workspaceName,
  canPublishPublic,
  audience,
  onChoice,
  onListed,
  onRequirePassword,
  onPassword,
}: {
  workspaceName?: string;
  canPublishPublic: boolean;
  audience: CreateAudienceState;
  automaticPreview: boolean;
  onChoice: (choice: CreateAudienceChoice) => void;
  onListed: (listed: boolean) => void;
  onRequirePassword: (required: boolean) => void;
  onPassword: (password: string) => void;
}) {
  const widerChoice: CreateAudienceChoice = workspaceName ? "workspace" : "public";
  const widerLabel = workspaceName ? `Everyone in ${workspaceName}` : "Public link";
  const publicDisabled = !workspaceName && !canPublishPublic;

  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold text-fg">Audience</h2>
        <p className="text-xs text-muted">Choose who can open this canvas after it publishes.</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {[
          {
            value: "private" as const,
            label: "Restricted",
            description: "Only you and people or teams you add can open it.",
            disabled: false,
          },
          {
            value: widerChoice,
            label: widerLabel,
            description: workspaceName
              ? automaticPreview
                ? "Workspace members can open it. Anyone with the link can see the published cover. To hide it first, start Restricted and choose Hidden in Share."
                : "Anyone in this workspace with the link can open it."
              : "Anyone with the link can open it.",
            disabled: publicDisabled,
          },
        ].map((option) => (
          <label
            key={option.value}
            className={cn(
              "flex cursor-pointer gap-3 rounded-lg border px-3 py-3",
              audience.choice === option.value
                ? "border-accent/45 bg-accent-subtle/70"
                : "border-border bg-surface",
              option.disabled && "cursor-not-allowed opacity-55",
            )}
          >
            <input
              type="radio"
              aria-label={option.label}
              name="create-audience"
              value={option.value}
              checked={audience.choice === option.value}
              disabled={option.disabled}
              onChange={() => onChoice(option.value)}
              className="mt-0.5 size-4 accent-[var(--color-accent)]"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-fg">{option.label}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                {option.description}
              </span>
            </span>
          </label>
        ))}
      </div>

      {publicDisabled && (
        <p className="text-xs text-muted">Public links are unavailable for your account.</p>
      )}

      {audience.choice === "workspace" && (
        <label className="flex items-start gap-2.5 rounded-lg border border-border bg-surface px-3 py-2.5">
          <input
            type="checkbox"
            aria-label="List in Shared"
            checked={audience.listed}
            onChange={(event) => onListed(event.target.checked)}
            className="mt-0.5 size-4 accent-[var(--color-accent)]"
          />
          <span>
            <span className="block text-sm font-medium text-fg">List in Shared</span>
            <span className="block text-xs text-muted">
              Help workspace members find it without changing who has access.
            </span>
          </span>
        </label>
      )}

      {audience.choice === "public" && (
        <div className="space-y-3 rounded-lg border border-border bg-surface px-3 py-2.5">
          <label className="flex items-start gap-2.5">
            <input
              type="checkbox"
              aria-label="Require password"
              checked={audience.requirePassword}
              onChange={(event) => onRequirePassword(event.target.checked)}
              className="mt-0.5 size-4 accent-[var(--color-accent)]"
            />
            <span>
              <span className="block text-sm font-medium text-fg">Require password</span>
              <span className="block text-xs text-muted">
                Visitors enter this password before the canvas opens.
              </span>
            </span>
          </label>
          {audience.requirePassword && (
            <Field
              label="Password"
              type="password"
              value={audience.password}
              onChange={(event) => onPassword(event.target.value)}
              placeholder="Enter a password"
              autoComplete="new-password"
            />
          )}
        </div>
      )}
    </section>
  );
}

/** A separate API host can serve deploys even in path mode. */
function ApiDeployPreview({ apiBaseUrl }: { apiBaseUrl?: string }) {
  const preview = deployCurl({ apiBaseUrl, id: "$CANVAS_ID" });
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-muted">Deploy command</p>
        <CopyButton value={preview} label="Copy" toastMessage="Snippet copied" />
      </div>
      <CodeBox value={preview} variant="block" />
      <p className="text-xs text-muted">
        Creating the canvas fills in its ID. Store the key separately as a CANVAS_KEY secret.
      </p>
    </div>
  );
}

function ApiSnippet({
  apiBaseUrl,
  result,
  onDone,
}: {
  apiBaseUrl?: string;
  result: { id: string; apiKey: string; url: string };
  onDone: () => void;
}) {
  const snippet = deployCurl({ apiBaseUrl, id: result.id });
  return (
    <div className="space-y-5">
      {/* The key is shown once, here. Navigating away forfeits it (regenerate to recover). */}
      <div className="space-y-2">
        <p className="text-sm font-semibold text-fg">Your secret key (shown once)</p>
        <CodeBox value={result.apiKey} copy copyToast="Key copied" />
        <p className="text-xs text-muted">
          Store it as a CANVAS_KEY secret now. The command below uses that variable. If you lose the
          key, regenerate it in settings.
        </p>
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold text-fg">Deploy with the API</p>
          <CopyButton value={snippet} label="Copy" toastMessage="Snippet copied" />
        </div>
        <CodeBox value={snippet} variant="block" />
      </div>
      <Button onClick={onDone}>Manage canvas</Button>
    </div>
  );
}

const StandaloneAsset = lazy(() =>
  import("../components/StandaloneAsset.js").then((m) => ({ default: m.StandaloneAsset })),
);
