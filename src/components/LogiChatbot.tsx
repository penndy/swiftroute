import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Loader2,
  MessageSquare,
  RotateCcw,
  Send,
  X,
  Zap,
} from 'lucide-react';
import {
  LOGI_MAX_MESSAGE_CHARS,
  LOGI_STANDARD_MODEL,
  type LogiChatMessage,
  type LogiModelId,
} from '../utils/logiChat';
import {
  DEMO_DISPLAY_TRACKING_ID,
  formatTrackingId,
  isValidTrackingId,
  normalizeTrackingId,
} from '../utils/swiftroute';
import { apiUrl } from '../lib/api';

interface ChatTurnItem extends LogiChatMessage {
  id: string;
  model?: LogiModelId;
}

interface LogiChatbotProps {
  activeTrackingId?: string | null;
}

function renderFormattedText(text: string): React.ReactNode {
  const segments = text.split(/(\*\*[^*]+\*\*)/g);
  return segments.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const LogiChatbot: React.FC<LogiChatbotProps> = ({ activeTrackingId }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [fastMode, setFastMode] = useState(false);
  const [messages, setMessages] = useState<ChatTurnItem[]>([]);
  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const canonicalActiveId = useMemo(() => {
    if (!activeTrackingId) return null;
    const normalized = normalizeTrackingId(activeTrackingId);
    return isValidTrackingId(normalized) ? normalized : null;
  }, [activeTrackingId]);

  const formattedActiveId = canonicalActiveId ? formatTrackingId(canonicalActiveId) : null;

  const starterPrompts = useMemo(() => {
    const first = formattedActiveId
      ? `Summarize status for ${formattedActiveId}`
      : `Check status of ${DEMO_DISPLAY_TRACKING_ID}`;
    return [
      first,
      'What do the 5 milestone stages mean?',
      'How does Privacy Shield protect recipients?',
    ];
  }, [formattedActiveId]);

  useEffect(() => {
    if (!isOpen) return;
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, isSending, errorMsg, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 50);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen]);

  const sendMessage = async (rawText: string, options?: { skipAppendUser?: boolean }) => {
    const trimmed = rawText.trim().slice(0, LOGI_MAX_MESSAGE_CHARS);
    if (!trimmed || isSending) return;

    setErrorMsg(null);
    setLastFailedPrompt(null);

    const nextHistory: ChatTurnItem[] = options?.skipAppendUser
      ? messages
      : [
          ...messages,
          {
            id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: 'user',
            text: trimmed,
          },
        ];

    if (!options?.skipAppendUser) {
      setMessages(nextHistory);
      setDraft('');
    }

    setIsSending(true);

    try {
      const res = await fetch(apiUrl('/api/chat'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: nextHistory.map((m) => ({ role: m.role, text: m.text })),
          activeTrackingId: canonicalActiveId || undefined,
          fastMode,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        model?: LogiModelId;
        error?: string;
      };

      if (!res.ok || typeof data.reply !== 'string' || !data.reply.trim()) {
        throw new Error(
          data.error || `Unable to reach LOGI right now (HTTP ${res.status}).`,
        );
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'model',
          text: data.reply!.trim(),
          model: data.model || LOGI_STANDARD_MODEL,
        },
      ]);
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : 'LOGI could not process your request right now.';
      setErrorMsg(msg);
      setLastFailedPrompt(trimmed);
    } finally {
      setIsSending(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessage(draft);
  };

  const handleReset = () => {
    if (isSending) return;
    setMessages([]);
    setErrorMsg(null);
    setLastFailedPrompt(null);
    setDraft('');
    inputRef.current?.focus();
  };

  return (
    <>
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          aria-label="Open LOGI assistant"
          aria-expanded={false}
          data-testid="logi-launcher-btn"
          className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-40 inline-flex items-center gap-2.5 rounded-2xl bg-[#00553F] hover:bg-[#00382E] text-white px-4 py-3 border border-emerald-400/25 shadow-lg shadow-emerald-950/25 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-xl cursor-pointer whitespace-nowrap"
        >
          <span className="w-7 h-7 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
            <MessageSquare className="w-4 h-4 text-emerald-100" />
          </span>
          <span className="font-display font-bold text-sm tracking-wide">LOGI</span>
        </button>
      )}

      {isOpen && (
        <section
          role="dialog"
          aria-label="LOGI SwiftRoute Assistant"
          data-testid="logi-chat-drawer"
          className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-50 w-[min(calc(100vw-2rem),24.5rem)] h-[min(34rem,calc(100dvh-2rem))] bg-white border border-sky-200 rounded-2xl shadow-2xl shadow-slate-900/20 flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="bg-[#00382E] text-white px-4 py-3 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center shrink-0">
                <Bot className="w-4 h-4 text-emerald-200" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display font-bold text-sm leading-tight truncate">
                  LOGI
                </h2>
                <p className="text-[11px] text-emerald-100/80 whitespace-nowrap">
                  Parcel Assistant
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setFastMode((prev) => !prev)}
                aria-pressed={fastMode}
                title={
                  fastMode
                    ? 'Fast replies active (Flash Lite). Switch to Standard.'
                    : 'Standard reasoning active. Switch to Fast replies.'
                }
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  fastMode
                    ? 'bg-emerald-400/25 text-emerald-100 border border-emerald-300/40'
                    : 'bg-white/10 text-emerald-100/90 hover:bg-white/15 border border-transparent'
                }`}
              >
                <Zap className="w-3 h-3" />
                <span>{fastMode ? 'Fast' : 'Standard'}</span>
              </button>

              <button
                type="button"
                onClick={handleReset}
                disabled={isSending}
                aria-label="New conversation"
                title="New conversation"
                className="p-1.5 rounded-lg text-emerald-100/85 hover:text-white hover:bg-white/10 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Close LOGI assistant"
                title="Close"
                data-testid="logi-close-btn"
                className="p-1.5 rounded-lg text-emerald-100/85 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Optional Active Parcel Context */}
          {formattedActiveId && (
            <div className="bg-sky-50 border-b border-sky-100 px-4 py-1.5 text-xs text-sky-900 flex items-center justify-between gap-2 shrink-0">
              <span>Active parcel context</span>
              <span className="font-mono font-semibold tabular-nums text-sky-950">
                {formattedActiveId}
              </span>
            </div>
          )}

          {/* Scrollable Message Thread */}
          <div
            data-testid="logi-message-thread"
            className="flex-1 overflow-y-auto px-4 py-3.5 space-y-3 bg-slate-50/70"
          >
            <div className="flex flex-col items-start gap-1">
              <span className="text-[11px] font-semibold text-emerald-800 px-1">
                LOGI
              </span>
              <div className="bg-white border border-slate-200 text-slate-800 rounded-2xl rounded-tl-sm px-3.5 py-2.5 text-sm leading-relaxed shadow-xs">
                Hello, I&apos;m LOGI. Ask me about a 12-character tracking ID, milestone
                stages, service tiers, or how SwiftRoute Privacy Shield works.
              </div>
            </div>

            {messages.length === 0 && (
              <div className="pt-1 space-y-1.5">
                <p className="text-[11px] font-medium text-slate-500 px-1">
                  Suggested questions
                </p>
                <div className="flex flex-col gap-1.5">
                  {starterPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void sendMessage(prompt)}
                      disabled={isSending}
                      className="text-left rounded-xl border border-sky-200 bg-white hover:bg-sky-50 hover:border-sky-300 px-3 py-2 text-xs font-medium text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) =>
              msg.role === 'user' ? (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] bg-[#00553F] text-white rounded-2xl rounded-br-sm px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words">
                    {msg.text}
                  </div>
                </div>
              ) : (
                <div key={msg.id} className="flex flex-col items-start gap-1">
                  <span className="text-[11px] font-semibold text-emerald-800 px-1">
                    LOGI
                  </span>
                  <div className="max-w-[90%] bg-white border border-slate-200 text-slate-800 rounded-2xl rounded-tl-sm px-3.5 py-2.5 text-sm leading-relaxed shadow-xs whitespace-pre-wrap break-words">
                    {renderFormattedText(msg.text)}
                  </div>
                </div>
              ),
            )}

            {isSending && (
              <div className="flex flex-col items-start gap-1" role="status" aria-live="polite">
                <span className="text-[11px] font-semibold text-emerald-800 px-1">
                  LOGI
                </span>
                <div className="inline-flex items-center gap-2 bg-white border border-slate-200 text-slate-600 rounded-2xl rounded-tl-sm px-3.5 py-2.5 text-sm shadow-xs">
                  <Loader2 className="w-4 h-4 text-[#00553F] animate-spin shrink-0" />
                  <span>LOGI is thinking...</span>
                </div>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                data-testid="logi-error-banner"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-900 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0 space-y-1.5">
                  <p className="leading-relaxed break-words">{errorMsg}</p>
                  {lastFailedPrompt && (
                    <button
                      type="button"
                      onClick={() =>
                        void sendMessage(lastFailedPrompt, { skipAppendUser: true })
                      }
                      disabled={isSending}
                      className="inline-flex items-center font-semibold text-rose-950 underline hover:text-rose-700 cursor-pointer"
                    >
                      Retry message
                    </button>
                  )}
                </div>
              </div>
            )}

            <div ref={threadEndRef} />
          </div>

          {/* Input Composer */}
          <form
            onSubmit={handleSubmit}
            className="border-t border-slate-200 bg-white p-3 flex items-center gap-2 shrink-0"
          >
            <input
              ref={inputRef}
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={LOGI_MAX_MESSAGE_CHARS}
              placeholder="Ask LOGI about a parcel or tier..."
              aria-label="Message LOGI"
              data-testid="logi-chat-input"
              disabled={isSending}
              className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#00553F] focus:outline-none disabled:bg-slate-50"
            />
            <button
              type="submit"
              disabled={isSending || !draft.trim()}
              aria-label="Send message"
              data-testid="logi-send-btn"
              className="inline-flex items-center justify-center rounded-xl bg-[#00553F] hover:bg-[#00382E] disabled:opacity-45 text-white px-3.5 py-2 text-sm font-medium transition-colors shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </section>
      )}
    </>
  );
};
