import { cn } from '@documenso/ui/lib/utils';

import { HelpFooterLink } from '~/components/general/help/help-links';

export type SourceCodeNoticeProps = {
  className?: string;
};

/**
 * Solid Ten Sign: the quiet "Help" footer line of the public pages (recipient, share, signed-out,
 * in-person).
 *
 * The name is historical: the line used to carry a "Source code" link too. Joe, 2026-12-05: the
 * source link shows only in the Help FAQ ("Where is the source code of Solid Ten Sign?"), which
 * this link leads to. Do not add the source link back here. The name stays so the upstream
 * layouts that import it need no change.
 */
export const SourceCodeNotice = ({ className }: SourceCodeNoticeProps) => (
  <div className={cn('text-center text-[11px] text-muted-foreground/70', className)} data-testid="source-code-notice">
    <HelpFooterLink className="no-underline hover:underline" />
  </div>
);
