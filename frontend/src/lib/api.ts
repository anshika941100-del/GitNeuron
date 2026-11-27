import type { IndexStatus, SourceChunk, ReasoningStep, FileTreeNode, Template, ModelOption } from "./types";

const BASE = "/api";

async function responseError(res: Response, fallback: string): Promise<Error> {
  try {
    const body: unknown = await res.json();
    if (typeof body === "string" && body) return new Error(body);
    if (body && typeof body === "object" && "detail" in body) {
      const detail = body.detail;
      if (typeof detail === "string" && detail) return new Error(detail);
      if (detail !== undefined && detail !== null) return new Error(JSON.stringify(detail));
    }
  } catch {
    // Non-JSON error responses use the status text below.
  }
  return new Error(res.statusText || `${fallback} (${res.status})`);
}

async function asJson<T>(res: Response): Promise<T> {
  if (!res.ok) throw await responseError(res, "Request failed");
  return res.json();
}

export function indexRepository(repoUrl: string, branch?: string): Promise<IndexStatus> {
  return fetch(`${BASE}/repos`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ repo_url: repoUrl, branch: branch || null }),
  }).then((r) => asJson<IndexStatus>(r));
}

export function getIndexStatus(repoId: string): Promise<IndexStatus> {
  return fetch(`${BASE}/repos/${repoId}/status`).then((r) => asJson<IndexStatus>(r));
}

export interface ChatApiResponse {
  answer: string;
  sources: SourceChunk[];
  reasoning: ReasoningStep[];
  model_used: string;
}

export interface SandboxPayload {
  files: Record<string, { content: string }>;
  template: string;
  title: string;
}

export function sendChat(
  repoId: string,
  message: string,
  history: { role: string; content: string }[],
  templateId?: string,
  modelOverride?: string
): Promise<ChatApiResponse> {
  return fetch(`${BASE}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      repo_id: repoId, message, history,
      template_id: templateId || null, model_override: modelOverride || null,
    }),
  }).then((r) => asJson<ChatApiResponse>(r));
}

export function getModels(): Promise<ModelOption[]> {
  return fetch(`${BASE}/models`).then((r) => asJson<ModelOption[]>(r));
}

/**
 * Streams the live agent reasoning canvas: calls `onStep` for every
 * reasoning step as it happens and `onFinal` once with the completed
 * answer. Uses a raw `fetch` + ReadableStream reader (not `EventSource`,
 * which can't send a POST body) to parse the backend's SSE response.
 */
export async function sendChatStream(
  repoId: string,
  message: string,
  history: { role: string; content: string }[],
  templateId: string | undefined,
  modelOverride: string | undefined,
  onStep: (step: ReasoningStep) => void,
  onFinal: (res: ChatApiResponse) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`${BASE}/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      repo_id: repoId, message, history,
      template_id: templateId || null, model_override: modelOverride || null,
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    if (!res.ok) throw await responseError(res, "Chat request failed");
    throw new Error("Chat response did not include a readable stream.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let receivedFinal = false;

  function dispatch(rawEvent: string) {
    let eventType = "";
    const dataLines: string[] = [];
    for (const line of rawEvent.split("\n")) {
      if (line.startsWith("event:")) eventType = line.slice("event:".length).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trimStart());
    }
    if (!eventType || !dataLines.length) return;

    const data = JSON.parse(dataLines.join("\n"));
    if (eventType === "step") onStep(data as ReasoningStep);
    else if (eventType === "final") {
      receivedFinal = true;
      onFinal(data as ChatApiResponse);
    } else if (eventType === "error") {
      throw new Error(data.detail || data.message || "Chat stream failed");
    }
  }

  while (true) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, "\n");

    let sepIndex;
    while ((sepIndex = buffer.indexOf("\n\n")) !== -1) {
      const rawEvent = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);
      dispatch(rawEvent);
    }
    if (done) {
      if (buffer.trim()) dispatch(buffer);
      break;
    }
  }
  if (!receivedFinal) throw new Error("Chat stream ended before an answer was received.");
}

export function getFileTree(repoId: string): Promise<FileTreeNode> {
  return fetch(`${BASE}/repos/${repoId}/files`).then((r) => asJson<FileTreeNode>(r));
}

export function getTemplates(): Promise<Template[]> {
  return fetch(`${BASE}/templates`).then((r) => asJson<Template[]>(r));
}

export function exportGist(title: string, content: string): Promise<{ url: string }> {
  return fetch(`${BASE}/export/gist`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, content }),
  }).then((r) => asJson<{ url: string }>(r));
}

export async function exportPdf(title: string, content: string, sources: SourceChunk[]): Promise<void> {
  const res = await fetch(`${BASE}/export/pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, content, sources }),
  });
  if (!res.ok) {
    throw await responseError(res, "PDF export failed");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${title.replace(/\s+/g, "_").slice(0, 40) || "gitneuron-export"}.pdf`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportSandbox(title: string, files: Record<string, string>): Promise<SandboxPayload> {
  return fetch(`${BASE}/export/sandbox`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, files }),
  }).then((r) => asJson<SandboxPayload>(r));
}
