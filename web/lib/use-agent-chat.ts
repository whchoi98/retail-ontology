'use client';

// One conversation with the tool-use agent (POST /api/chat, SSE). Shared by
// the chat page and the logistics helper panel so both stop, fail and reset the
// same way.
//
// The client sends one message per turn. The server stores each turn in
// AgentCore Memory under the session id, and the agent reads earlier context
// only through its `memory_recall` tool — earlier turns are not replayed into
// the prompt. A turn the user stops keeps the text that already arrived and is
// marked `stopped`.

import { useCallback, useEffect, useRef, useState } from 'react';

import * as api from '@/lib/api-client';

export type ToolCall = { tool: string; input: unknown };

export type ChatTurn = {
  role: 'user' | 'assistant';
  text: string;
  toolLogs?: ToolCall[];
  /** The stream failed or ended early; shown under whatever text arrived. */
  error?: string;
  /** The user pressed 「중단」. */
  stopped?: boolean;
};

/** The API reports a failure inside the stream as a `stop` whose text starts with this. */
const SERVER_ERROR_PREFIX = '[오류]';

function newSessionId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

/** Apply `patch` to the trailing assistant turn (no-op if there is none). */
function patchLastAssistant(turns: ChatTurn[], patch: (last: ChatTurn) => ChatTurn): ChatTurn[] {
  const last = turns[turns.length - 1];
  if (last?.role !== 'assistant') return turns;
  return [...turns.slice(0, -1), patch(last)];
}

export function useAgentChat({ sessionPrefix, actorId }: { sessionPrefix: string; actorId?: string }) {
  const [sessionId, setSessionId] = useState(() => newSessionId(sessionPrefix));
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [phases, setPhases] = useState<api.ChatPhase[]>([]);
  /** Tool calls of the turn in progress (or the last one). */
  const [toolLog, setToolLog] = useState<ToolCall[]>([]);
  // The stream in flight. Every callback checks it is still this one, so late
  // events from a stopped or reset stream are dropped.
  const liveRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    liveRef.current?.abort();
    liveRef.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const send = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text || liveRef.current) return;
    const controller = new AbortController();
    liveRef.current = controller;
    const isLive = () => liveRef.current === controller;

    setMessages((m) => [...m, { role: 'user', text }, { role: 'assistant', text: '', toolLogs: [] }]);
    setStreaming(true);
    setPhases([]);
    setToolLog([]);

    let answer = '';
    let finished = false;
    const calls: ToolCall[] = [];
    const patch = (fields: Partial<ChatTurn>) =>
      setMessages((m) => patchLastAssistant(m, (last) => ({ ...last, ...fields })));

    try {
      await api.chatStream(
        { session_id: sessionId, message: text, actor_id: actorId },
        (event) => {
          if (!isLive()) return;
          if (event.type === 'phase') {
            setPhases((p) => [...p, event.data]);
          } else if (event.type === 'log') {
            calls.push(event.data);
            setToolLog([...calls]);
            patch({ toolLogs: [...calls] });
          } else if (event.type === 'delta') {
            answer += event.data.text;
            patch({ text: answer });
          } else if (event.type === 'stop') {
            finished = true;
            const final = event.data.final ?? '';
            if (final.startsWith(SERVER_ERROR_PREFIX)) {
              // Keep what already streamed; the failure goes under it.
              patch({ error: final.slice(SERVER_ERROR_PREFIX.length).trim() });
            } else {
              patch({ text: final });
            }
          }
        },
        controller.signal,
      );
      if (isLive() && !finished) patch({ error: '응답이 끝나기 전에 연결이 끊겼습니다' });
    } catch (e) {
      if (isLive()) patch({ error: e instanceof Error ? e.message : '응답을 받지 못했습니다' });
    } finally {
      if (isLive()) {
        liveRef.current = null;
        setStreaming(false);
      }
    }
  }, [sessionId, actorId]);

  /** 「중단」 — cancel the answer in flight and keep what already arrived. */
  const stop = useCallback(() => {
    if (!liveRef.current) return;
    cancel();
    setStreaming(false);
    setMessages((m) => patchLastAssistant(m, (last) => ({ ...last, stopped: true })));
  }, [cancel]);

  /** Start a new conversation: new session id, empty transcript. */
  const reset = useCallback(() => {
    cancel();
    setStreaming(false);
    setMessages([]);
    setPhases([]);
    setToolLog([]);
    setSessionId(newSessionId(sessionPrefix));
  }, [cancel, sessionPrefix]);

  return { sessionId, messages, streaming, phases, toolLog, send, stop, reset };
}
