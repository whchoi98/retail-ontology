'use client';

// The helper tab of the logistics page: the same tool-use agent as the chat
// page (POST /api/chat), asked about stock, distance and routes without
// leaving the map. It fills its parent and never floats.

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, RotateCcw, Square } from 'lucide-react';

import { MarkdownView } from '@/components/MarkdownView';
import { CHAT_MESSAGE_MAX } from '@/lib/input-limits';
import { useActivePersona } from '@/lib/persona-context';
import { useAgentChat } from '@/lib/use-agent-chat';

// Each maps to a logistics tool of the agent (api/services/agent.py):
// nearest_warehouses, inventory_lookup, shortest_path. Warehouse names resolve
// by substring for a route; a stock question by warehouse needs its id.
const SAMPLES = [
  '서울에서 가장 가까운 냉장 거점 5개',
  '시카 진정 크림 재고가 가장 많은 거점은?',
  '마컬 송파에서 쿠팡 광주FC까지 최단 경로',
  '이마트 평택RDC(wh_005) 보유 재고 상위 10개',
  '부산에서 가까운 거점 3개와 거리',
];

export function LogisticsChatPanel() {
  const { active, ownSwitches } = useActivePersona();
  const { messages, streaming, send, stop, reset } =
    useAgentChat({ sessionPrefix: 'logis', actorId: active?.id });
  const [input, setInput] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Set by 「중단」: once the input is enabled again, focus returns to it (the
  // stop button that was pressed has been replaced by the send button).
  const refocusRef = useRef(false);

  // The persona is the memory actor, so a switch made here starts a new
  // conversation. One followed from another tab does not count (`ownSwitches`)
  // and leaves this conversation alone. The first run is the stored persona
  // being applied on mount, when there is nothing to clear.
  const seenSwitches = useRef(ownSwitches);
  useEffect(() => {
    if (seenSwitches.current === ownSwitches) return;
    seenSwitches.current = ownSwitches;
    reset();
  }, [ownSwitches, reset]);

  // Follow the answer as it arrives.
  useEffect(() => {
    const box = scrollRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages]);

  useEffect(() => {
    if (streaming || !refocusRef.current) return;
    refocusRef.current = false;
    inputRef.current?.focus();
  }, [streaming]);

  function submit(text: string) {
    if (!text.trim() || streaming) return;
    setInput('');
    send(text);
  }

  function stopAnswer() {
    refocusRef.current = true;
    stop();
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {messages.length === 0 ? (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
          <div>
            <div className="label mb-2">추천 질문</div>
            <div className="flex flex-col gap-2">
              {SAMPLES.map((s) => (
                <button key={s} type="button" onClick={() => submit(s)} className="chip">
                  {s}
                </button>
              ))}
            </div>
          </div>
          <p className="text-xs leading-5 text-ink-500">
            에이전트가 가까운 거점(nearest_warehouses), 최단 경로(shortest_path), 재고(inventory_lookup) 도구로
            그래프를 조회해 답합니다
          </p>
        </div>
      ) : (
        <div
          ref={scrollRef}
          role="log"
          aria-live="polite"
          aria-busy={streaming}
          aria-label="물류 도우미 대화"
          className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1"
        >
          {messages.map((m, i) => {
            const waiting = streaming && i === messages.length - 1 && !m.text;
            return (
              <div
                key={i}
                className={`rounded-md border border-ink-700 p-3 ${
                  m.role === 'user' ? 'ml-6 bg-ink-800' : 'bg-ink-900'
                }`}
              >
                <div className="label mb-1">{m.role === 'user' ? '사용자' : '물류 도우미'}</div>
                {m.role === 'user' ? (
                  <p className="whitespace-pre-wrap break-words text-sm leading-6 text-ink-100">{m.text}</p>
                ) : waiting ? (
                  <p className="flex items-center gap-2 text-sm text-ink-500">
                    <span className="live-dot" aria-hidden /> 답변을 준비하고 있습니다
                  </p>
                ) : (
                  m.text && <MarkdownView text={m.text} />
                )}
                {m.error && (
                  <div role="alert" className="notice notice-bad mt-2 flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden />
                    <span className="min-w-0 break-words">{m.error}</span>
                  </div>
                )}
                {m.stopped && (
                  <div className="mt-2 flex items-center gap-2 text-xs text-ink-500">
                    <Square className="h-3 w-3 shrink-0" strokeWidth={1.5} aria-hidden />
                    중단됨
                  </div>
                )}
                {m.role === 'assistant' && m.toolLogs && m.toolLogs.length > 0 && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs text-ink-400 transition-colors hover:text-ink-100">
                      도구 호출 {m.toolLogs.length}건
                    </summary>
                    <ol className="mt-2 space-y-1">
                      {m.toolLogs.map((t, j) => (
                        <li key={j} className="flex items-center gap-2 font-mono text-2xs text-ink-400">
                          <span className="w-4 tabular-nums text-ink-500">{j + 1}</span>
                          {t.tool}
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}

      <form
        onSubmit={(e) => { e.preventDefault(); submit(input); }}
        className="flex shrink-0 gap-2 border-t border-ink-700 pt-3"
      >
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={streaming}
          maxLength={CHAT_MESSAGE_MAX}
          aria-label="물류 도우미에게 보낼 질문"
          placeholder="재고, 거리, 경로를 질문"
          className="field field-sm min-w-0 flex-1"
        />
        {/* Distinct keys: without them React reuses the one <button> and flips its
            type to "submit" inside the click, so 「중단」 would also submit the form. */}
        {streaming ? (
          <button
            key="stop"
            type="button"
            onClick={stopAnswer}
            title="응답 생성을 중단합니다. 지금까지 받은 내용은 남습니다"
            className="btn btn-sm btn-danger"
          >
            <Square strokeWidth={1.5} aria-hidden /> 중단
          </button>
        ) : (
          <button key="send" type="submit" disabled={!input.trim()} className="btn btn-sm btn-primary">
            전송
          </button>
        )}
        {messages.length > 0 && (
          <button
            type="button"
            onClick={reset}
            title="대화를 지우고 새 세션으로 시작"
            aria-label="새 대화"
            className="btn btn-sm btn-ghost px-2"
          >
            <RotateCcw strokeWidth={1.5} aria-hidden />
          </button>
        )}
      </form>
    </div>
  );
}
