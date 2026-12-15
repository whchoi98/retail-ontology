'use client';

// Shared markdown renderer used by chat / insights / logistics chat panel.
// react-markdown v10 + remark-gfm covers tables, task lists, strikethrough,
// autolinks, plus the standard inline + block grammar. Styles live in
// globals.css under `.chat-markdown` so every consumer gets the same
// look without re-importing a CSS module.

import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Links in model output open in a new tab. Followed in place they would
// replace the page, and the conversation with it. `href` arrives already
// sanitized by react-markdown's default urlTransform (javascript: and the
// like are dropped).
const MARKDOWN_COMPONENTS: Components = {
  a({ href, title, children }) {
    return (
      <a href={href} title={title} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
};

export function MarkdownView({ text, className = '' }: { text: string; className?: string }) {
  return (
    <div className={`chat-markdown ${className}`.trim()}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>{text}</ReactMarkdown>
    </div>
  );
}
