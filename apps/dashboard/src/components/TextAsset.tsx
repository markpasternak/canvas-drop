import { Lexer, type Token } from "marked";
import { type ReactNode, useMemo, useState } from "react";
import { tableWindow, textView } from "../lib/asset-preview.js";
import { fileLabel } from "../lib/file-kind.js";
import { Button } from "./Button.js";

function Table({ text, path }: { text: string; path: string }) {
  const parsed = useMemo(() => {
    try {
      return tableWindow(text, fileLabel({ path }) === "TSV" ? "\t" : ",");
    } catch {
      return null;
    }
  }, [text, path]);
  const [sort, setSort] = useState<{ index: number; ascending: boolean }>();
  const [filter, setFilter] = useState("");
  const [columns = [], ...records] = parsed?.rows ?? [];
  if (!parsed) return <p>Unclosed quotation mark. Check the source.</p>;
  const width = records.reduce((n, row) => Math.max(n, row.length), columns.length);
  const filtered = records.filter((row) =>
    row.some((cell) => cell.toLowerCase().includes(filter.toLowerCase())),
  );
  if (sort) {
    const compare = new Intl.Collator(undefined, { numeric: true });
    filtered.sort(
      (a, b) =>
        compare.compare(a[sort.index] ?? "", b[sort.index] ?? "") * (sort.ascending ? 1 : -1),
    );
  }
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 p-3 text-xs text-muted">
        <input
          type="search"
          aria-label="Filter visible rows"
          placeholder="Filter rows"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="w-44 rounded-md border border-border bg-surface px-2 py-1.5 text-sm text-fg"
        />
        {filtered.length} of {records.length} rows · {width} columns
        {parsed.clipped && (
          <span>Preview limited to 200 rows, 48 columns and 2,048 characters per cell.</span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-separate border-spacing-0 text-left text-sm tabular-nums">
          <thead className="sticky top-0 bg-surface-sunken">
            <tr>
              {Array.from({ length: width }, (_, index) => (
                <th
                  key={JSON.stringify([columns[index], index])}
                  aria-sort={
                    sort?.index === index ? (sort.ascending ? "ascending" : "descending") : "none"
                  }
                  className="border-y border-border font-medium"
                >
                  <button
                    className="block min-h-10 w-full whitespace-nowrap px-3 text-left"
                    type="button"
                    onClick={() =>
                      setSort({ index, ascending: sort?.index !== index || !sort.ascending })
                    }
                  >
                    {columns[index] || `Column ${index + 1}`}
                    {sort?.index === index ? (sort.ascending ? " ↑" : " ↓") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map((row) => (
              <tr className="hover:bg-surface-hover" key={records.indexOf(row)}>
                {row.map((cell, j) => (
                  <td
                    key={JSON.stringify([columns[j], j])}
                    className="max-w-96 border-b border-border px-3 py-2 align-top whitespace-pre-wrap break-words"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Branch({ name, node, depth = 0 }: { name: string; node: unknown; depth?: number }) {
  const [expanded, setExpanded] = useState(depth === 0);
  const [limit, setLimit] = useState(40);
  const label = <span className="text-muted">{name}</span>;
  if (node === null || typeof node !== "object")
    return (
      <div className="py-1">
        {label} <span className="text-accent">{JSON.stringify(node)}</span>
      </div>
    );
  if (depth >= 12) return <p>{label} · Open source to see deeper levels</p>;
  const keys = Array.isArray(node) ? null : Object.keys(node);
  const length = Array.isArray(node) ? node.length : (keys?.length ?? 0);
  return (
    <div>
      <button
        type="button"
        aria-expanded={expanded}
        className="py-1.5 text-left hover:text-accent"
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? "▾" : "▸"} {label} {Array.isArray(node) ? `[${length}]` : `{ ${length} }`}
      </button>
      {expanded && (
        <div className="ml-1 border-l border-border pl-3">
          {(
            keys?.slice(0, limit) ??
            Array.from({ length: Math.min(length, limit) }, (_, i) => String(i))
          ).map((k) => (
            <Branch
              key={k}
              name={k}
              node={(node as Record<string, unknown>)[k]}
              depth={depth + 1}
            />
          ))}
          {length > limit && (
            <Button size="sm" variant="ghost" onClick={() => setLimit((n) => n + 40)}>
              More items
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// Render only structural Markdown tokens as React text. Raw HTML, images,
// multimedia and links never become active elements or network requests.
export function markdown(source: string, marks?: { lines: Set<number>; className: string }) {
  if (source.length > 100000) return <p>Use source to read Markdown over 100,000 characters.</p>;
  let remaining = 4000;
  function render(items: Token[], depth = 0): ReactNode {
    if (depth > 20 || items.length > remaining) throw new Error();
    remaining -= items.length;
    let position = 0;
    return items.map((t) => {
      const tokenId = `${t.type}:${position}`;
      position += t.raw.length + 1;
      const children = () =>
        "tokens" in t && t.tokens ? render(t.tokens, depth + 1) : "text" in t ? t.text : t.raw;
      switch (t.type) {
        case "space":
          return null;
        case "heading":
          return (
            <h2
              key={tokenId}
              className={t.depth === 1 ? "text-2xl font-semibold" : "mt-6 text-lg font-semibold"}
            >
              {children()}
            </h2>
          );
        case "paragraph":
          return <p key={tokenId}>{children()}</p>;
        case "br":
          return <br key={tokenId} />;
        case "hr":
          return <hr key={tokenId} className="border-border" />;
        case "code":
          return (
            <pre key={tokenId} className="overflow-auto rounded-md bg-surface-sunken p-3 text-sm">
              {t.text}
            </pre>
          );
        case "codespan":
          return (
            <code key={tokenId} className="rounded bg-surface-sunken px-1 text-sm">
              {t.text}
            </code>
          );
        case "blockquote":
          return (
            <blockquote key={tokenId} className="border-l-2 border-border-strong pl-4 text-muted">
              {children()}
            </blockquote>
          );
        case "strong":
          return <strong key={tokenId}>{children()}</strong>;
        case "em":
          return <em key={tokenId}>{children()}</em>;
        case "del":
          return <del key={tokenId}>{children()}</del>;
        case "list":
          return (
            <ul key={tokenId} className={t.ordered ? "list-decimal pl-5" : "list-disc pl-5"}>
              {render(t.items, depth + 1)}
            </ul>
          );
        case "list_item":
          return <li key={tokenId}>{children()}</li>;
        case "link":
          return (
            <span key={tokenId} className="text-accent" title={t.href}>
              {children()}
            </span>
          );
        case "image":
          return (
            <span key={tokenId} className="text-subtle">
              [Image · {t.text}]
            </span>
          );
        case "text":
          return <span key={tokenId}>{children()}</span>;
        default:
          return (
            <span className="whitespace-pre-wrap" key={tokenId}>
              {t.raw}
            </span>
          );
      }
    });
  }
  try {
    return (
      <article className="mx-auto max-w-[68ch] space-y-4 p-5 leading-relaxed [overflow-wrap:anywhere] sm:p-9">
        {(() => {
          const tokens = Lexer.lex(source);
          const nodes = render(tokens);
          if (!marks || !Array.isArray(nodes)) return nodes;
          let line = 1;
          return tokens.map((t, i) => {
            const start = line,
              parts = t.raw.split("\n");
            line += parts.length - 1;
            const changed = parts.some(
              (part, j) => (part || j < parts.length - 1) && marks.lines.has(start + j),
            );
            return (
              nodes[i] && (
                <div key={nodes[i].key} className={changed ? marks.className : undefined}>
                  {nodes[i]}
                </div>
              )
            );
          });
        })()}
      </article>
    );
  } catch {
    return <p className="p-4">This document is too complex to preview. Open source to read it.</p>;
  }
}

export function TextAsset({ path, text }: { path: string; text: string }) {
  const kind = textView(path);
  return (
    <div className="h-full overflow-auto bg-surface text-sm text-fg">
      {kind === "Read" ? (
        markdown(text)
      ) : kind === "Tree" ? (
        <JsonTree text={text} />
      ) : (
        <Table text={text} path={path} />
      )}
    </div>
  );
}
function JsonTree({ text }: { text: string }) {
  const data = useMemo(() => {
    try {
      return { root: JSON.parse(text) as unknown };
    } catch {
      return null;
    }
  }, [text]);
  if (!data) return <p className="p-4">Invalid JSON. Open source to correct the file.</p>;
  return (
    <div className="p-4 font-mono text-xs [overflow-wrap:anywhere]">
      <Branch name="Root" node={data.root} />
    </div>
  );
}
