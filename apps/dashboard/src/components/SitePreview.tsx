import { NativeSelect } from "./NativeSelect.js";

export function PreviewWidth({
  width,
  onChange,
}: {
  width: string;
  onChange: (width: string) => void;
}) {
  return (
    <NativeSelect
      aria-label="Preview width"
      wrapperClassName="w-auto"
      controlSize="sm"
      value={width}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="fit">Fit pane</option>
      <option value="390">Phone · 390 px</option>
      <option value="1280">Laptop · 1280 px</option>
    </NativeSelect>
  );
}

/** The dashboard-owned wrapper contains only a policy and a sandboxed
 * frame. Its frame-src also applies when a link tries to navigate the frame
 * away from the selected version. Never interpolate a project's HTML here. */
function versionFrame(src: string, scripts: boolean, page = "") {
  const url = new URL(src, window.location.origin);
  if (
    url.origin !== window.location.origin ||
    !/^\/api\/canvases\/[\w-]+\/versions\/\d+\/preview\/[\w-]+\/(site|run)(-[a-f0-9]{32})?\/$/.test(
      url.pathname,
    )
  )
    throw Error("Invalid preview URL");
  const target = new URL(page.split("/").map(encodeURIComponent).join("/"), url);
  if (!target.href.startsWith(url.href)) throw Error("Invalid preview page");
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = `default-src 'none'; style-src 'unsafe-inline'; frame-src ${url.origin}${url.pathname}; base-uri 'none'; form-action 'none'`;
  const frame = document.createElement("iframe");
  frame.title = "Version preview";
  frame.setAttribute(
    "sandbox",
    scripts ? "allow-scripts allow-same-site-none-cookies" : "allow-same-site-none-cookies",
  );
  frame.style.cssText = "position:fixed;inset:0;border:0;width:100%;height:100%";
  frame.src = target.href;
  return `<!doctype html>${policy.outerHTML}<body>${frame.outerHTML}</body>`;
}

/** No same-origin access. Replacing the frame stops a previous run,
 * while width changes keep its form and playback state. */
export function SitePreview({
  title,
  src,
  width,
  scripts,
  frameKey,
  history = false,
  page,
}: {
  title: string;
  src: string;
  width: string;
  scripts: boolean;
  frameKey: string;
  history?: boolean;
  /** A page of the saved site. Its home page opens without one. */
  page?: string;
}) {
  return (
    <div className="h-full overflow-auto bg-surface-sunken">
      <div className="mx-auto h-full" style={{ width: width === "fit" ? "100%" : Number(width) }}>
        {history ? (
          <iframe
            key={frameKey}
            title={title}
            className="block h-full w-full bg-surface"
            srcDoc={versionFrame(src, scripts, page)}
          />
        ) : (
          <iframe
            key={frameKey}
            title={title}
            src={src}
            className="block h-full w-full bg-surface"
            sandbox={scripts ? "allow-scripts allow-forms" : ""}
          />
        )}
      </div>
    </div>
  );
}
