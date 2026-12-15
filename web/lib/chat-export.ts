// Export a conversation as Markdown or PDF. The PDF is a rendered image of a
// printable copy of the transcript (html2canvas → jsPDF), so Korean text needs
// no embedded font; both libraries load on demand to stay out of the page
// bundle.

import type { ChatTurn } from './use-agent-chat';

function stamp(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function speaker(turn: ChatTurn): string {
  return turn.role === 'user' ? '사용자' : '에이전트';
}

/** Body of a turn as plain text, with what happened to it when it did not finish. */
function turnBody(turn: ChatTurn): string {
  const parts = [turn.text];
  if (turn.error) parts.push(`오류: ${turn.error}`);
  if (turn.stopped) parts.push('(사용자가 응답을 중단함)');
  return parts.filter(Boolean).join('\n\n') || '(빈 메시지)';
}

export function chatFileName(sessionId: string, ext: 'md' | 'pdf'): string {
  return `chat-${sessionId.replace(/^[a-z]+_/, '')}-${Date.now()}.${ext}`;
}

export function chatMarkdown(sessionId: string, messages: ChatTurn[]): string {
  const lines: string[] = [
    '# 대화형 에이전트 대화 기록',
    '',
    `- 세션: \`${sessionId}\``,
    `- 추출: ${stamp()}`,
    `- 메시지 수: ${messages.length}`,
    '',
    '---',
    '',
  ];
  messages.forEach((m, i) => {
    lines.push(`## ${i + 1}. ${speaker(m)}`, '', turnBody(m), '');
    if (m.role === 'assistant' && m.toolLogs && m.toolLogs.length > 0) {
      lines.push(`<details><summary>도구 호출 ${m.toolLogs.length}건</summary>`, '');
      m.toolLogs.forEach((t) => lines.push(`- **${t.tool}** \`${JSON.stringify(t.input)}\``));
      lines.push('', '</details>', '');
    }
  });
  return lines.join('\n');
}

export function downloadText(filename: string, text: string, type = 'text/markdown;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, style: Partial<CSSStyleDeclaration>, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node.style, style);
  if (text !== undefined) node.textContent = text;
  return node;
}

export async function downloadChatPdf(sessionId: string, messages: ChatTurn[]): Promise<void> {
  const [{ default: jsPDF }, { default: html2canvas }] = await Promise.all([
    import('jspdf'),
    import('html2canvas'),
  ]);

  // Off-screen, at a fixed width so the capture has the same pixel size on
  // every viewport. A printed page: dark text on white, in the page's own font.
  const host = el('div', {
    position: 'fixed', left: '-10000px', top: '0', width: '760px', padding: '24px 28px',
    background: '#ffffff', color: '#141415',
    fontFamily: getComputedStyle(document.body).fontFamily,
    fontSize: '13px', lineHeight: '1.65',
  });
  host.appendChild(el('h1', {
    fontSize: '18px', fontWeight: '500', margin: '0 0 4px',
  }, '대화형 에이전트 대화 기록'));
  host.appendChild(el('div', {
    fontSize: '11px', color: '#85858b', marginBottom: '16px', paddingBottom: '12px',
    borderBottom: '1px solid #dadadd',
  }, `세션 ${sessionId}, 추출 ${stamp()}, 메시지 ${messages.length}건`));

  messages.forEach((m, i) => {
    const wrap = el('div', {
      margin: '0 0 12px', padding: '12px 16px', border: '1px solid #dadadd', borderRadius: '8px',
      background: m.role === 'user' ? '#f5f5f6' : '#ffffff', pageBreakInside: 'avoid',
    });
    wrap.appendChild(el('div', {
      fontSize: '11px', color: '#85858b', marginBottom: '4px',
    }, `${i + 1}. ${speaker(m)}`));
    wrap.appendChild(el('div', {
      whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '12.5px', lineHeight: '1.6',
    }, turnBody(m)));

    if (m.role === 'assistant' && m.toolLogs && m.toolLogs.length > 0) {
      const tools = el('div', { fontSize: '10.5px', color: '#85858b', marginTop: '8px' });
      tools.appendChild(el('div', {}, `도구 호출 ${m.toolLogs.length}건`));
      const list = el('ul', { margin: '4px 0 0 16px', padding: '0' });
      m.toolLogs.forEach((t) => {
        const item = el('li', {});
        item.appendChild(el('span', { color: '#141415' }, t.tool));
        item.appendChild(el('span', {
          fontFamily: 'ui-monospace, Menlo, monospace', marginLeft: '4px',
        }, JSON.stringify(t.input)));
        list.appendChild(item);
      });
      tools.appendChild(list);
      wrap.appendChild(tools);
    }
    host.appendChild(wrap);
  });

  document.body.appendChild(host);
  try {
    const canvas = await html2canvas(host, {
      scale: 2, // sharp at print zoom
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false,
    });
    const pdf = new jsPDF('p', 'mm', 'a4');
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const imgHeight = (canvas.height * pageWidth) / canvas.width;
    const imgData = canvas.toDataURL('image/jpeg', 0.95);

    // One tall image placed at a shifting offset; jsPDF clips to each page.
    let heightLeft = imgHeight;
    let position = 0;
    pdf.addImage(imgData, 'JPEG', 0, position, pageWidth, imgHeight);
    heightLeft -= pageHeight;
    while (heightLeft > 0) {
      position -= pageHeight;
      pdf.addPage();
      pdf.addImage(imgData, 'JPEG', 0, position, pageWidth, imgHeight);
      heightLeft -= pageHeight;
    }
    pdf.save(chatFileName(sessionId, 'pdf'));
  } finally {
    host.remove();
  }
}
