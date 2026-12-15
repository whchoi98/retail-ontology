import type { Metadata } from 'next';
import { IBM_Plex_Mono, IBM_Plex_Sans_KR } from 'next/font/google';
import './globals.css';

import { PersonaProvider } from '@/lib/persona-context';
import { Sidebar } from '@/components/Sidebar';
import { PersonaSwitch } from '@/components/PersonaSwitch';
import { GuidedTour } from '@/components/GuidedTour';

// IBM Plex Sans KR for the interface, IBM Plex Mono for ids, codes and
// figures. Weights are limited to the three the design uses (400 / 500 / 600).
const ui = IBM_Plex_Sans_KR({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  display: 'swap',
  variable: '--font-ui',
});

const code = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  display: 'swap',
  variable: '--font-code',
});

export const metadata: Metadata = {
  title: 'Ontology Retail — 리테일·CPG 지식 그래프 데모',
  description: 'AWS Bedrock, AgentCore, Neptune 기반 의미 검색, 대화형 에이전트, MD 인사이트와 13개 시나리오',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko" className={`${ui.variable} ${code.variable} dark`}>
      <body className="font-sans antialiased h-screen overflow-hidden bg-ink-950 text-ink-100">
        <PersonaProvider>
          <div className="flex h-screen overflow-hidden">
            <Sidebar />
            <main className="relative flex-1 min-w-0 flex flex-col overflow-hidden">
              {/* Global controls float over the right end of the page's own
                  header row (PageHeader reserves the space), so there is one
                  56px header line instead of two stacked bars. */}
              <div className="absolute top-0 right-6 z-30 h-14 flex items-center gap-2">
                <GuidedTour />
                <PersonaSwitch />
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
                {children}
              </div>
            </main>
          </div>
        </PersonaProvider>
      </body>
    </html>
  );
}
