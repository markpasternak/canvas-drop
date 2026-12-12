import { useEffect, useState } from "react";
import type { DraftFile } from "../lib/api.js";
import { binaryView, previewBytes, textView } from "../lib/asset-preview.js";
import { draftAssetUrl, fileLabel, isImage } from "../lib/file-kind.js";
import { formatBytes } from "../lib/format.js";
import { BinaryAsset } from "./BinaryAsset.js";
import { TextAsset } from "./TextAsset.js";

// Local selections use their Blob directly. After creating a draft, preview
// the stored, hash-pinned bytes. Never navigate the dashboard to these files.
export function StandaloneAsset({
  source,
  retry = 0,
}: {
  retry?: number;
  source: { path: string; body: Blob } | { id: string; file: DraftFile };
}) {
  const body = "body" in source ? source.body : null;
  const file =
    "file" in source ? source.file : { path: source.path, mime: "", size: source.body.size };
  const { path, size } = file;
  const src = "id" in source ? draftAssetUrl(source.id, file, retry) : "";
  const kind = binaryView(path);
  const image = isImage(file) || fileLabel(file) === "SVG";
  const limit = (fileLabel(file) === "SVG" ? 2 : fileLabel(file) === "GIF" ? 12 : 24) * 1024 * 1024;
  const [result, setResult] = useState<{ blob: Blob | null; url: string; value: string } | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const value = result?.blob === body && result.url === src ? result.value : undefined;
  useEffect(() => {
    setFailed(false);
    if (kind) return;
    if (image) {
      if (size > limit) return;
      const url = body ? URL.createObjectURL(body) : src;
      setResult({ blob: body, url: src, value: url });
      return () => {
        if (body) URL.revokeObjectURL(url);
      };
    }
    if (size > 2 * 1024 * 1024) return;
    const ctrl = new AbortController();
    void (body ? body.arrayBuffer() : previewBytes(src, 2 * 1024 * 1024, ctrl.signal))
      .then((data) => {
        if (!ctrl.signal.aborted)
          setResult({ blob: body, url: src, value: new TextDecoder().decode(data) });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFailed(true);
      });
    return () => ctrl.abort();
  }, [body, kind, src, image, size, limit]);
  const large = image ? size > limit : !kind && size > 2 * 1024 * 1024;
  return (
    <div className="flex h-[min(48dvh,28rem)] min-h-56 flex-col overflow-hidden rounded-lg border border-border bg-surface">
      <p className="truncate border-b border-border px-3 py-2 text-xs font-medium text-muted">
        {path} · {formatBytes(size)}
      </p>
      <div className="min-h-0 flex-1 overflow-auto">
        {large || failed ? (
          <p className="p-3 text-sm text-muted">
            {large ? "Too large for an inline preview." : "Preview unavailable."} You can still
            download the saved file in the editor.
          </p>
        ) : kind ? (
          <BinaryAsset
            key={src || path}
            path={path}
            size={size}
            src={src}
            local={body ?? undefined}
          />
        ) : value === undefined ? (
          <p role="status" className="p-3">
            Opening…
          </p>
        ) : image ? (
          <img
            className="h-full w-full object-contain"
            src={value}
            alt={path}
            onError={() => setFailed(true)}
          />
        ) : textView(path) ? (
          <TextAsset path={path} text={value} />
        ) : (
          <pre className="p-3 font-mono text-xs whitespace-pre-wrap break-all">{value}</pre>
        )}
      </div>
    </div>
  );
}
