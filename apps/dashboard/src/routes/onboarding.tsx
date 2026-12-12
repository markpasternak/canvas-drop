import { ArrowRight, ArrowSquareOut, Code, FileHtml, FolderOpen } from "@phosphor-icons/react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AgentSetup } from "../components/AgentSetup.js";
import { CopyButton } from "../components/CopyButton.js";

const DEPLOY_SNIPPET = `# Set CANVAS_API to the Deploy API base URL (no trailing slash).
# Set CANVAS_ID and supply CANVAS_KEY from your CI secret store.
# Publish the static files in site.zip as a live version.
curl -fsS -X PUT "$CANVAS_API/v1/canvases/$CANVAS_ID/deploy" \\
  -H "Authorization: Bearer $CANVAS_KEY" \\
  --data-binary @site.zip`;

function PathCard({
  icon,
  title,
  body,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group grid w-full grid-cols-[auto_1fr_auto] items-start gap-x-3 gap-y-1 border-b border-border py-3 text-left transition-colors hover:bg-surface-hover"
    >
      <span className="mt-0.5 text-accent">{icon}</span>
      <span className="text-sm font-semibold text-fg">{title}</span>

      <ArrowRight
        size={14}
        weight="bold"
        aria-hidden
        className="mt-1 text-accent transition-transform duration-100 motion-safe:group-hover:translate-x-0.5"
      />
      <span className="col-start-2 text-sm text-muted">{body}</span>
    </button>
  );
}

/** First-run page (§6.9.9): the three fastest paths to a live URL + the agent
 * snippet. Auto-shown to zero-canvas users (from the list), and reachable at
 * /onboarding directly. */
export default function Onboarding() {
  const navigate = useNavigate();
  const standalone = useLocation({ select: (location) => location.pathname === "/onboarding" });
  const Heading = standalone ? "h1" : "h2";
  const SectionHeading = standalone ? "h2" : "h3";
  const go = (method: string) => navigate({ to: "/new", search: { method } });

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 space-y-1">
          <Heading
            className={
              standalone
                ? "font-display text-h1 leading-tight tracking-[var(--display-tracking)]"
                : "text-xl font-semibold"
            }
          >
            Ship your first canvas
          </Heading>
          <p className="max-w-2xl text-sm text-muted">
            A canvas is a web page or app with its own link. Read the{" "}
            <a
              href="/docs/quickstart"
              className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
            >
              Quickstart guide
              <ArrowSquareOut size={13} weight="bold" aria-hidden />
            </a>
            .
          </p>
        </div>
      </header>

      <section aria-label="Member quickstart" className="space-y-3 border-b border-border pb-5">
        <SectionHeading className="font-semibold text-h2 text-fg">
          Three steps to a working link
        </SectionHeading>
        <ol className="grid gap-3 text-sm sm:grid-cols-3">
          <li>
            <strong className="block font-semibold">1. Start a draft</strong>Use your own files or{" "}
            <button
              className="text-accent underline"
              type="button"
              onClick={() => void go("workshop")}
            >
              try the workshop planner
            </button>
            .
          </li>
          <li>
            <strong className="block font-semibold">2. Check the result</strong>Preview on a phone
            and laptop. Check who can open the link before you publish.
          </li>
          <li>
            <strong className="block font-semibold">3. Share the link</strong>Add a teammate in
            Share, check their access and copy the link.
          </li>
        </ol>
      </section>
      <div className="grid items-start gap-8 lg:grid-cols-[1fr_1.1fr]">
        <section
          className="min-w-0 rounded-xl border border-border bg-surface px-4 py-4 sm:px-5"
          aria-label="Creation paths"
        >
          <SectionHeading className="font-semibold text-h2 text-fg">
            Start from your files
          </SectionHeading>
          <PathCard
            icon={<FileHtml size={18} aria-hidden />}
            title="Paste HTML"
            body="Preview a page or snippet as a draft."
            onClick={() => go("paste")}
          />
          <PathCard
            icon={<FolderOpen size={18} aria-hidden />}
            title="Upload files"
            body="Choose files, a folder or a ZIP. Keep your folder structure."
            onClick={() => go("folder")}
          />
          <details className="space-y-4 pt-2">
            <summary className="cd-touch-target cursor-pointer py-3 text-sm font-medium">
              Deploy from a script or CI
            </summary>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-prose text-sm text-muted">
                Create a canvas for its ID and deploy key. Store the key as a CI secret. Each upload
                publishes a live version. Use the{" "}
                <a href="/docs/api/deploy-api" className="text-accent underline">
                  Deploy API address
                </a>{" "}
                supplied by your instance. A sign-in gateway may remove the authorization header.
              </p>
              <button
                type="button"
                onClick={() => go("api")}
                className="min-h-11 rounded-md border border-border px-4 text-sm hover:bg-surface-hover"
              >
                Create a canvas for the API
              </button>
              <CopyButton
                value={DEPLOY_SNIPPET}
                label="Copy snippet"
                toastMessage="Snippet copied"
              />
            </div>
            <pre className="overflow-x-auto rounded-lg border border-border bg-surface-sunken p-4 font-mono text-xs leading-relaxed text-muted">
              {DEPLOY_SNIPPET}
            </pre>
          </details>
        </section>
        <section
          className="min-w-0 space-y-3 lg:border-l lg:border-border lg:pl-8"
          aria-labelledby="connect-agent-title"
        >
          <SectionHeading
            id="connect-agent-title"
            className="flex items-center gap-2 font-semibold text-h2 text-fg"
          >
            <Code size={20} className="text-accent" aria-hidden />
            Connect your agent
          </SectionHeading>
          <p className="max-w-prose text-sm leading-relaxed text-muted">
            Connect through MCP to create, edit and publish with your account’s permissions. Sign in
            once without a deploy key.
          </p>
          <AgentSetup />
          <a
            href="/docs/agents/mcp"
            className="inline-flex min-h-11 items-center gap-2 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover"
          >
            How to connect your agent <ArrowRight size={16} aria-hidden />
          </a>
        </section>
      </div>
    </div>
  );
}
