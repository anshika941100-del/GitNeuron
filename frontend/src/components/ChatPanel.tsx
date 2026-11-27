import { FormEvent, useEffect, useRef, useState } from "react";
import type { ChatMessage, ModelOption, Template } from "../lib/types";
import MessageBubble from "./MessageBubble";
import TemplateSelector from "./TemplateSelector";
import ModelSelector from "./ModelSelector";

interface Props {
  messages: ChatMessage[];
  onSend: (text: string) => void;
  disabled: boolean;
  placeholder: string;
  templates: Template[];
  templateId: string;
  onTemplateChange: (id: string) => void;
  models: ModelOption[];
  modelId: string;
  onModelChange: (id: string) => void;
}

interface SpeechRecognitionResultEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

interface SpeechWindow extends Window {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

// Minimal, dependency-free voice input: browsers expose SpeechRecognition
// under a vendor-prefixed name, so this feature degrades silently (the
// mic button just doesn't render) wherever it isn't supported.
function getSpeechRecognition(): SpeechRecognitionConstructor | null {
  const w = window as SpeechWindow;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export default function ChatPanel({
  messages, onSend, disabled, placeholder, templates, templateId, onTemplateChange,
  models, modelId, onModelChange,
}: Props) {
  const [draft, setDraft] = useState("");
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => () => {
    const recognition = recognitionRef.current;
    if (!recognition) return;
    recognition.onresult = null;
    recognition.onend = null;
    recognition.onerror = null;
    try {
      recognition.stop();
    } catch {
      // The browser may already have stopped recognition during unmount.
    }
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, messages[messages.length - 1]?.content, messages[messages.length - 1]?.reasoning?.length]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 140)}px`;
    textarea.style.overflowY = textarea.scrollHeight > 140 ? "auto" : "hidden";
  }, [draft]);

  const SpeechRecognitionCtor = getSpeechRecognition();

  function toggleVoice() {
    if (!SpeechRecognitionCtor) return;
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        setListening(false);
        setVoiceError("Voice input could not be stopped.");
      }
      return;
    }
    setVoiceError(null);
    try {
      const recognition = new SpeechRecognitionCtor();
      recognition.lang = "en-US";
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.onresult = (e) => {
        const result = e.results[0]?.[0]?.transcript;
        if (result) setDraft((prev) => (prev ? `${prev} ${result}` : result));
      };
      recognition.onend = () => setListening(false);
      recognition.onerror = () => {
        setListening(false);
        setVoiceError("Voice input failed. Check microphone permissions and try again.");
      };
      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setVoiceError("Voice input could not be started. Check microphone permissions.");
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!draft.trim() || disabled) return;
    onSend(draft.trim());
    setDraft("");
  }

  return (
    <div className="chat-panel">
      <div className="chat-panel__scroll">
        {messages.length === 0 && (
          <div className="chat-panel__empty">
            Ask anything about this repository — file structure, how a function works,
            where something is implemented, or why a design decision was made.
          </div>
        )}
        {messages.map((m, i) => (
          <MessageBubble key={i} message={m} />
        ))}
        <div ref={endRef} />
      </div>

      <div className="chat-panel__controls">
        <TemplateSelector templates={templates} value={templateId} onChange={onTemplateChange} />
        <ModelSelector models={models} value={modelId} onChange={onModelChange} />
      </div>

      <form className="chat-panel__composer" onSubmit={handleSubmit}>
        {SpeechRecognitionCtor && (
          <button
            type="button"
            className={`chat-panel__mic ${listening ? "chat-panel__mic--active" : ""}`}
            onClick={toggleVoice}
            title={listening ? "Stop listening" : "Ask by voice"}
            aria-label={listening ? "Stop voice input" : "Ask by voice"}
            aria-pressed={listening}
          >
            ●
          </button>
        )}
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSubmit(e);
            }
          }}
          placeholder={listening ? "Listening…" : placeholder}
          disabled={disabled}
          rows={1}
        />
        <button type="submit" disabled={disabled || !draft.trim()}>
          Ask
        </button>
      </form>
      {voiceError && <p className="chat-panel__voice-error" role="status">{voiceError}</p>}
    </div>
  );
}
