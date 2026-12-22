'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight, HelpCircle } from 'lucide-react';

interface StepGuideStripProps {
  stepLabel: string;
  summary: string;
  details: string[];
  guideHref?: string;
}

export function StepGuideStrip({
  stepLabel,
  summary,
  details,
  guideHref = '/guide',
}: StepGuideStripProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/40 px-4 py-3">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <div className="flex items-center gap-2.5 text-xs">
          <HelpCircle className="h-4 w-4 shrink-0 text-emerald-400" />
          <span className="font-semibold text-emerald-400">{stepLabel}</span>
          <span className="text-zinc-300">{summary}</span>
        </div>
        {open ? (
          <ChevronDown className="h-4 w-4 shrink-0 text-zinc-500" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
        )}
      </button>

      {open && (
        <div className="mt-3 border-t border-zinc-800/80 pt-3 text-xs text-zinc-400">
          <ul className="list-disc space-y-1 pl-5">
            {details.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <Link
            href={guideHref}
            className="mt-2.5 inline-block font-medium text-emerald-400 hover:underline"
          >
            Open full User Guide →
          </Link>
        </div>
      )}
    </div>
  );
}
