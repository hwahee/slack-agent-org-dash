import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useI18n } from '../../i18n/locale-context';
import { Button } from '../../ui/button';

/**
 * Copies `text` to the clipboard: an icon only, so it fits next to what it
 * copies. The label is the accessible name and the tooltip; after a copy the
 * icon turns into a check and "Copied" is announced for a moment. Where the
 * browser refuses the clipboard (no permission, not a secure origin), that is
 * announced instead; it is never an unhandled rejection.
 */
export function CopyButton({
  text,
  label,
  testId,
}: {
  text: string;
  label: string;
  testId: string;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  useEffect(() => {
    if (result === null) return;
    const timer = setTimeout(() => setResult(null), 1500);
    return () => clearTimeout(timer);
  }, [result]);
  const name = t('testbed.copy.label', { what: label });
  const copied = result === 'copied';
  const notice = result === null ? '' : t(copied ? 'testbed.copy.done' : 'testbed.copy.failed');

  return (
    <Button
      variant="ghost"
      data-copy-button=""
      testId={testId}
      aria-label={name}
      title={notice === '' ? name : notice}
      data-copied={copied || undefined}
      data-copy-failed={result === 'failed' || undefined}
      onClick={() => {
        // `navigator.clipboard` is missing outside a secure origin.
        const write =
          navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'));
        write.then(
          () => setResult('copied'),
          () => setResult('failed'),
        );
      }}
    >
      {copied ? <Check aria-hidden size="1em" /> : <Copy aria-hidden size="1em" />}
      <span className="visually-hidden" aria-live="polite">
        {notice}
      </span>
    </Button>
  );
}
