import { useCallback, useEffect, useRef, useState } from "react";
import RepoBar from "./components/RepoBar";
import ChatPanel from "./components/ChatPanel";
import FileTree from "./components/FileTree";
import { getFileTree, getIndexStatus, getModels, getTemplates, indexRepository, sendChatStream } from "./lib/api";
import type { ChatMessage, FileTreeNode, IndexStatus, ModelOption, Template } from "./lib/types";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export default function App() {
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [indexing, setIndexing] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [asking, setAsking] = useState(false);
  const [fileTree, setFileTree] = useState<FileTreeNode | null>(null);
  const [fileTreeError, setFileTreeError] = useState<string | null>(null);
  const [catalogErrors, setCatalogErrors] = useState<string[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateId, setTemplateId] = useState("default");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [modelId, setModelId] = useState(""); // "" = Auto (backend fallback chain)
  const pollRef = useRef<number | null>(null);
  const indexRequestRef = useRef(0);
  const chatRequestRef = useRef(0);
  const chatAbortRef = useRef<AbortController | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    indexRequestRef.current += 1;
    chatRequestRef.current += 1;
    stopPolling();
    chatAbortRef.current?.abort();
  }, [stopPolling]);

  useEffect(() => {
    let cancelled = false;
    getTemplates()
      .then((loadedTemplates) => {
        if (!cancelled) setTemplates(loadedTemplates);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setCatalogErrors((previous) => [...previous, `Templates unavailable: ${errorMessage(error, "request failed")}`]);
        }
      });
    getModels()
      .then((loadedModels) => {
        if (!cancelled) setModels(loadedModels);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setCatalogErrors((previous) => [...previous, `Models unavailable: ${errorMessage(error, "request failed")}`]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (status?.status === "ready") {
      setFileTreeError(null);
      getFileTree(status.repo_id)
        .then((tree) => {
          if (!cancelled) {
            setFileTree(tree);
            setFileTreeError(null);
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setFileTree(null);
            setFileTreeError(`File structure unavailable: ${errorMessage(error, "request failed")}`);
          }
        });
    } else {
      setFileTree(null);
      setFileTreeError(null);
    }
    return () => {
      cancelled = true;
    };
  }, [status?.status, status?.repo_id]);

  async function handleIndex(url: string, branch: string) {
    const requestId = ++indexRequestRef.current;
    stopPolling();
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    chatRequestRef.current += 1;
    setMessages([]);
    setFileTree(null);
    setFileTreeError(null);
    setStatus(null);
    setIndexing(true);
    setAsking(false);
    try {
      const initial = await indexRepository(url, branch || undefined);
      if (indexRequestRef.current !== requestId) return;
      setStatus(initial);
      if (initial.status === "ready" || initial.status === "error") {
        setIndexing(false);
        return;
      }
      const poll = async () => {
        if (indexRequestRef.current !== requestId) return;
        try {
          const latest = await getIndexStatus(initial.repo_id);
          if (indexRequestRef.current !== requestId) return;
          setStatus(latest);
          if (latest.status === "ready" || latest.status === "error") {
            setIndexing(false);
            pollRef.current = null;
            return;
          }
          pollRef.current = window.setTimeout(poll, 1000);
        } catch (pollErr: unknown) {
          if (indexRequestRef.current !== requestId) return;
          setIndexing(false);
          pollRef.current = null;
          setStatus((prev) => ({
            repo_id: initial.repo_id,
            status: "error",
            message: errorMessage(pollErr, "Connection to backend lost or backend crashed."),
            files_indexed: prev?.files_indexed ?? 0,
            chunks_indexed: prev?.chunks_indexed ?? 0,
            repo_name: prev?.repo_name ?? "",
            default_branch: prev?.default_branch ?? "",
          }));
        }
      };
      pollRef.current = window.setTimeout(poll, 1000);
    } catch (err: unknown) {
      if (indexRequestRef.current !== requestId) return;
      setStatus({
        repo_id: "",
        status: "error",
        message: errorMessage(err, "Failed to start indexing."),
        files_indexed: 0,
        chunks_indexed: 0,
        repo_name: "",
        default_branch: "",
      });
      setIndexing(false);
    }
  }

  async function handleSend(text: string) {
    if (!status || status.status !== "ready") return;
    const requestId = ++chatRequestRef.current;
    const controller = new AbortController();
    chatAbortRef.current = controller;

    const userMessage: ChatMessage = { role: "user", content: text };
    const history = [...messages, userMessage].map((m) => ({ role: m.role, content: m.content }));

    // Placeholder assistant turn that fills in live as reasoning steps stream in.
    const placeholder: ChatMessage = { role: "assistant", content: "", reasoning: [], streaming: true };
    setMessages((prev) => [...prev, userMessage, placeholder]);
    setAsking(true);

    try {
      await sendChatStream(
        status.repo_id,
        text,
        history.slice(0, -1),
        templateId,
        modelId || undefined,
        (step) => {
          if (chatRequestRef.current !== requestId) return;
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (!last || !last.streaming) return prev;
            copy[copy.length - 1] = { ...last, reasoning: [...(last.reasoning ?? []), step] };
            return copy;
          });
        },
        (final) => {
          if (chatRequestRef.current !== requestId) return;
          setMessages((prev) => {
            const copy = [...prev];
            const last = copy[copy.length - 1];
            if (!last || !last.streaming) return prev;
            copy[copy.length - 1] = {
              ...last,
              content: final.answer,
              sources: final.sources,
              modelUsed: final.model_used,
              streaming: false,
            };
            return copy;
          });
        },
        controller.signal
      );
    } catch (err: unknown) {
      if (chatRequestRef.current !== requestId) return;
      setMessages((prev) => {
        const copy = [...prev];
        if (!copy[copy.length - 1]?.streaming) return prev;
        copy[copy.length - 1] = {
          role: "assistant",
          content: `_${errorMessage(err, "Something went wrong.")}_`,
          streaming: false,
        };
        return copy;
      });
    } finally {
      if (chatRequestRef.current === requestId) {
        chatAbortRef.current = null;
        setAsking(false);
      }
    }
  }

  const ready = status?.status === "ready";

  return (
    <div className="app">
      <header className="app__header">
        <div className="app__brand">
          <span className="app__brand-mark">GN</span>
          <div>
            <div className="app__brand-name">GitNeuron</div>
            <div className="app__brand-tag">Chat with any GitHub repository</div>
          </div>
        </div>
      </header>

      <RepoBar onSubmit={handleIndex} status={status} busy={indexing} />

      {ready && <FileTree root={fileTree} />}
      {fileTreeError && <p className="app__error" role="status">{fileTreeError}</p>}
      {catalogErrors.map((error) => <p className="app__error" role="status" key={error}>{error}</p>)}

      <main className="app__main">
        <ChatPanel
          messages={messages}
          onSend={handleSend}
          disabled={!ready || asking}
          placeholder={
            ready
              ? "Ask about this repository…"
              : status?.status === "error"
              ? "Fix the repository error above to start chatting"
              : status
              ? "Waiting for indexing to finish…"
              : "Index a repository above to start chatting"
          }
          templates={templates}
          templateId={templateId}
          onTemplateChange={setTemplateId}
          models={models}
          modelId={modelId}
          onModelChange={setModelId}
        />
      </main>
    </div>
  );
}
