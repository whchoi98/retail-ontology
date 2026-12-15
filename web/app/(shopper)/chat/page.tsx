'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Download, FileText, RotateCcw, Square } from 'lucide-react';

import type { ChatPhase } from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { MarkdownView } from '@/components/MarkdownView';
import { chatFileName, chatMarkdown, downloadChatPdf, downloadText } from '@/lib/chat-export';
import { CHAT_MESSAGE_MAX } from '@/lib/input-limits';
import { useAgentChat } from '@/lib/use-agent-chat';

// Ten prompts across the five spine personas plus seasonal and membership
// questions. A click sends the prompt.
const SAMPLES: { label: string; topic: string }[] = [
  { label: '임신 6개월, 카페인 없는 따뜻한 음료 추천',       topic: '임산부' },
  { label: '4세 아이 간식, 글루텐프리이고 견과류 없이',      topic: '4세 아이' },
  { label: '다음 주 캠핑 BBQ 식자재 챙겨줘',                 topic: '캠퍼' },
  { label: '민감성 피부에 부담 없는 클렌저',                 topic: '민감성 피부' },
  { label: '글루텐 알레르기인데 라면 대신 뭐 먹을까?',       topic: '글루텐 알레르기' },
  { label: '시카 성분 들어간 가성비 좋은 토너',              topic: '민감성 피부' },
  { label: '추석 선물세트 5만원 이하로 추천',                topic: '계절' },
  { label: '임산부에게 안전한 비건 화장품',                  topic: '임산부' },
  { label: '신학기 어린이 영양제 추천',                      topic: '4세 아이' },
  { label: 'VIP 회원인데 최근 구매가 줄었어, 신상 추천',     topic: '멤버십' },
];

// Names for the phases the agent emits (api/services/agent.py). A tool phase
// (`tool:<name>`) shows the tool's own name.
const PHASE_LABEL: Record<string, string> = {
  guardrail: '입력 가드레일',
  memory: '메모리 저장',
  bedrock: 'Sonnet 5.5 추론',
  'guardrail-out': '응답 가드레일',
};

function phaseLabel(p: ChatPhase): string {
  if (p.name.startsWith('tool:')) return p.name.slice(5);
  if (p.name === 'bedrock') {
    const round = p.detail?.match(/round (\d+)/)?.[1];
    return round ? `${PHASE_LABEL.bedrock} ${round}회차` : PHASE_LABEL.bedrock;
  }
  return PHASE_LABEL[p.name] ?? p.name;
}

// Both panes end at the bottom of the viewport: 56px header + 24px padding
// above and below.
const PANE_HEIGHT = 'lg:h-[calc(100vh-6.5rem)]';

export default function ChatPage() {
  const { sessionId, messages, streaming, phases, toolLog, send, stop, reset } =
    useAgentChat({ sessionPrefix: 'sess' });
  const [input, setInput] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Set by 「중단」: once the input is enabled again, focus returns to it (the
  // stop button that was pressed has been replaced by the send button).
  const refocusRef = useRef(false);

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

  async function exportPdf() {
    if (messages.length === 0 || exporting) return;
    setExportError(null);
    setExporting(true);
    try {
      await downloadChatPdf(sessionId, messages);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <PageHeader
        code="B"
        title="대화형 에이전트"
        meta="Bedrock Converse 도구 호출(Sonnet 5.5), 도구 7종, AgentCore Memory, Guardrails"
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className={`flex min-h-[32rem] flex-col gap-4 ${PANE_HEIGHT}`}>
          <div className="flex min-h-8 items-center gap-3">
            <p className="min-w-0 flex-1 text-sm text-ink-400">
              질문마다 에이전트가 필요한 도구를 골라 호출합니다. 호출 내역은 오른쪽에 순서대로 표시됩니다
            </p>
            {messages.length > 0 && (
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={reset}
                  className="btn btn-sm btn-secondary"
                  title="대화를 지우고 새 세션으로 시작"
                >
                  <RotateCcw strokeWidth={1.5} aria-hidden /> 새 대화
                </button>
                <button
                  type="button"
                  onClick={() => downloadText(chatFileName(sessionId, 'md'), chatMarkdown(sessionId, messages))}
                  className="btn btn-sm btn-secondary"
                  title="대화 기록을 .md 파일로 저장"
                >
                  <FileText strokeWidth={1.5} aria-hidden /> MD
                </button>
                <button
                  type="button"
                  onClick={exportPdf}
                  disabled={exporting}
                  className="btn btn-sm btn-secondary"
                  title="대화 기록을 .pdf 파일로 저장"
                >
                  <Download strokeWidth={1.5} aria-hidden /> PDF
                </button>
              </div>
            )}
          </div>

          {exportError && (
            <div role="alert" className="notice notice-bad">PDF를 만들지 못했습니다. {exportError}</div>
          )}

          <form onSubmit={(e) => { e.preventDefault(); submit(input); }} className="flex gap-2">
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={streaming}
              maxLength={CHAT_MESSAGE_MAX}
              aria-label="에이전트에게 보낼 질문"
              placeholder="상품, 성분, 재고, 배송을 질문"
              className="field min-w-0 flex-1"
            />
            {/* Distinct keys: without them React reuses the one <button> and flips its
                type to "submit" inside the click, so 「중단」 would also submit the form. */}
            {streaming ? (
              <button
                key="stop"
                type="button"
                onClick={stopAnswer}
                title="응답 생성을 중단합니다. 지금까지 받은 내용은 남습니다"
                className="btn btn-danger"
              >
                <Square strokeWidth={1.5} aria-hidden /> 중단
              </button>
            ) : (
              <button key="send" type="submit" disabled={!input.trim()} className="btn btn-primary">
                전송
              </button>
            )}
          </form>

          {(streaming || phases.length > 0) && (
            <ol className="flex flex-wrap items-center gap-2" aria-label="에이전트 단계">
              {phases.map((p, i) => {
                // Phases arrive as they start, so the last one is the one running.
                const live = streaming && i === phases.length - 1;
                return (
                  <li key={i} className="tag max-w-full">
                    {live
                      ? <span className="live-dot" aria-hidden />
                      : <Check className="h-3 w-3 shrink-0 text-ink-500" strokeWidth={1.5} aria-hidden />}
                    <span className="truncate">{phaseLabel(p)}</span>
                  </li>
                );
              })}
            </ol>
          )}

          {messages.length === 0 && (
            <div>
              <div className="label mb-2">추천 질문</div>
              <div className="grid gap-2 sm:grid-cols-2">
                {SAMPLES.map((s) => (
                  <button key={s.label} type="button" onClick={() => submit(s.label)} className="chip">
                    <span className="min-w-0 flex-1">{s.label}</span>
                    <span className="shrink-0 text-xs text-ink-500">{s.topic}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div
            ref={scrollRef}
            role="log"
            aria-live="polite"
            aria-busy={streaming}
            aria-label="대화 내용"
            className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-2"
          >
            {messages.map((m, i) => {
              const waiting = streaming && i === messages.length - 1 && !m.text;
              return (
                <div
                  key={i}
                  className={`rounded-lg border border-ink-700 p-4 ${
                    m.role === 'user' ? 'ml-12 bg-ink-800' : 'mr-12 bg-ink-900'
                  }`}
                >
                  <div className="label mb-2">{m.role === 'user' ? '사용자' : '에이전트'}</div>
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
                </div>
              );
            })}
          </div>
        </section>

        <aside className={`card p-4 lg:overflow-y-auto ${PANE_HEIGHT}`}>
          <div className="mb-3 flex items-baseline gap-2">
            <h2 className="label">도구 호출 로그</h2>
            {toolLog.length > 0 && (
              <span className="font-mono text-2xs text-ink-500">{toolLog.length}건</span>
            )}
          </div>
          {toolLog.length === 0 ? (
            <p className="text-xs leading-5 text-ink-500">
              에이전트가 도구를 호출하면 이름과 입력값이 여기에 쌓입니다
            </p>
          ) : (
            <ol>
              {toolLog.map((t, i) => (
                <li key={i} className="border-t border-ink-700 py-3 first:border-t-0 first:pt-0 last:pb-0">
                  <div className="flex items-center gap-2">
                    <span className="w-4 font-mono text-2xs text-ink-500 tabular-nums">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-100">{t.tool}</span>
                  </div>
                  <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all pl-6 font-mono text-2xs leading-4 text-ink-400">
                    {JSON.stringify(t.input, null, 2)}
                  </pre>
                </li>
              ))}
            </ol>
          )}
        </aside>
      </div>
    </>
  );
}
