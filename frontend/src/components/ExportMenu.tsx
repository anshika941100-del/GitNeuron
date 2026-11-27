import { useEffect, useRef, useState } from "react";
import { exportGist, exportPdf, exportSandbox } from "../lib/api";
import type { SourceChunk } from "../lib/types";

interface Props {
  title: string;
  content: string;
  sources: SourceChunk[];
}

export default function ExportMenu({ title, content, sources }: Props) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const statusTimeoutRef = useRef<number | null>(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (statusTimeoutRef.current !== null) window.clearTimeout(statusTimeoutRef.current);
    };
  }, []);

  async function run(action: () => Promise<string | void>) {
    if (working) return;
    if (statusTimeoutRef.current !== null) window.clearTimeout(statusTimeoutRef.current);
    setWorking(true);
    setStatus("Working…");
    try {
      const result = await action();
      if (mountedRef.current) setStatus(typeof result === "string" ? result : "Done");
    } catch (err) {
      if (mountedRef.current) setStatus(err instanceof Error ? err.message : "Export failed");
    } finally {
      if (mountedRef.current) {
        setWorking(false);
        statusTimeoutRef.current = window.setTimeout(() => {
          setStatus(null);
          statusTimeoutRef.current = null;
        }, 4000);
      }
    }
  }

  function encodeBase64(value: string): string {
    const bytes = new TextEncoder().encode(value);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  return (
    <div className="export-menu">
      <button className="export-menu__trigger" disabled={working} onClick={() => setOpen((v) => !v)}>
        Export ⌄
      </button>
      {open && (
        <div className="export-menu__panel">
          <button
            disabled={working}
            onClick={() => {
              const popup = window.open("", "_blank");
              void run(async () => {
                try {
                  const res = await exportGist(title, content);
                  if (popup) popup.location.href = res.url;
                  return popup ? "Gist created" : res.url;
                } catch (error) {
                  popup?.close();
                  throw error;
                }
              });
            }}
          >
            Export to GitHub Gist
          </button>
          <button disabled={working} onClick={() => run(() => exportPdf(title, content, sources))}>
            Export as PDF
          </button>
          <button
            disabled={working}
            onClick={() => {
              const target = `codesandbox-${Date.now()}`;
              const popup = window.open("", target);
              void run(async () => {
                if (!popup) throw new Error("Allow pop-ups to open CodeSandbox.");
                try {
                  const payload = await exportSandbox(title, { "answer.md": content });
                  const form = document.createElement("form");
                  form.method = "POST";
                  form.action = "https://codesandbox.io/api/v1/sandboxes/define?json=1";
                  form.target = target;
                  const input = document.createElement("input");
                  input.type = "hidden";
                  input.name = "parameters";
                  input.value = encodeBase64(JSON.stringify(payload));
                  form.appendChild(input);
                  document.body.appendChild(form);
                  form.submit();
                  document.body.removeChild(form);
                  return "Opening CodeSandbox";
                } catch (error) {
                  popup.close();
                  throw error;
                }
              });
            }}
          >
            Open in CodeSandbox
          </button>
        </div>
      )}
      {status && (
        status.startsWith("https://")
          ? <a className="export-menu__status" href={status} target="_blank" rel="noreferrer">Gist created — open</a>
          : <span className="export-menu__status">{status}</span>
      )}
    </div>
  );
}
