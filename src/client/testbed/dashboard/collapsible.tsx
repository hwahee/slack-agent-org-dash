/**
 * A region that folds away (docs/testbed/dashboard.md §4). Folded, its
 * children stay mounted and are only hidden (`hidden`), so a store
 * subscription and input being edited (the lock-aware editors) survive
 * folding and unfolding. Whether it is open lives in the component only.
 */
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

import { TESTID } from '../../testing/testids';

/** @public */
export function Collapsible({
  title,
  defaultOpen = false,
  id,
  children,
}: {
  title: ReactNode;
  defaultOpen?: boolean;
  /** For the testids: `testbed.collapsible.<id>`, the head button `….toggle`. */
  id: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  return (
    <section
      className="tb-collapsible"
      data-open={open}
      data-testid={TESTID.testbed.collapsible(id)}
    >
      <h2 className="tb-collapsible__head">
        <button
          type="button"
          className="tb-collapsible__toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
          data-testid={TESTID.testbed.collapsibleToggle(id)}
        >
          {open ? <ChevronDown aria-hidden size="1em" /> : <ChevronRight aria-hidden size="1em" />}
          {title}
        </button>
      </h2>
      <div id={bodyId} className="tb-collapsible__body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}
