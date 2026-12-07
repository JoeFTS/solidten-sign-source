import type { TLocalField } from '@documenso/lib/client-only/hooks/use-editor-fields';
import { useCurrentEnvelopeEditor } from '@documenso/lib/client-only/providers/envelope-editor-provider';
import type { Size } from '@documenso/lib/utils/geometry';
import { type FieldFontSizeDirection, planFieldFontSizeStep } from '@documenso/lib/utils/solidten-field-size';
import { useLingui } from '@lingui/react/macro';
import type { LucideIcon } from 'lucide-react';
import { AArrowDownIcon, AArrowUpIcon } from 'lucide-react';
import { useSyncExternalStore } from 'react';

type EnvelopeCanvasFieldSizeButtonsProps = {
  selectedFields: TLocalField[];
  pageSize: Size;
};

/**
 * Smaller / Larger in the floating field menu. Each press is one font-size step on
 * every selected field that can take it; see `planFieldFontSizeStep`.
 */
export const EnvelopeCanvasFieldSizeButtons = ({ selectedFields, pageSize }: EnvelopeCanvasFieldSizeButtonsProps) => {
  const { t } = useLingui();
  const { editorFields } = useCurrentEnvelopeEditor();

  const getPlans = (direction: FieldFontSizeDirection) =>
    selectedFields.flatMap((field) => {
      const plan = planFieldFontSizeStep(field, direction, pageSize);

      return plan ? [{ formId: field.formId, plan }] : [];
    });

  const smallerPlans = getPlans('smaller');
  const largerPlans = getPlans('larger');

  const apply = (plans: typeof smallerPlans) => {
    for (const { formId, plan } of plans) {
      editorFields.updateFieldByFormId(formId, plan);
    }

    bumpFieldSizeRevision();
  };

  return (
    <>
      <FieldSizeButton
        title={t`Smaller`}
        icon={AArrowDownIcon}
        isDisabled={smallerPlans.length === 0}
        onClick={() => apply(smallerPlans)}
      />

      <FieldSizeButton
        title={t`Larger`}
        icon={AArrowUpIcon}
        isDisabled={largerPlans.length === 0}
        onClick={() => apply(largerPlans)}
      />
    </>
  );
};

type FieldSizeButtonProps = {
  title: string;
  icon: LucideIcon;
  isDisabled: boolean;
  onClick: () => void;
};

// Styled like `EnvelopeCanvasActionButton`, which has no disabled state.
const FieldSizeButton = ({ title, icon: Icon, isDisabled, onClick }: FieldSizeButtonProps) => {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={isDisabled}
      className="rounded-md p-1.5 text-foreground/70 transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
      onClick={onClick}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
};

/**
 * The side panel's field forms read their value once, when they mount. A press here
 * changes the font size from outside the form, so the panel is remounted (keyed on
 * this revision) to show the new value; otherwise its next edit would write back the
 * old size.
 */
let fieldSizeRevision = 0;
const fieldSizeRevisionListeners = new Set<() => void>();

const bumpFieldSizeRevision = () => {
  fieldSizeRevision += 1;

  for (const listener of fieldSizeRevisionListeners) {
    listener();
  }
};

const subscribeFieldSizeRevision = (listener: () => void) => {
  fieldSizeRevisionListeners.add(listener);

  return () => {
    fieldSizeRevisionListeners.delete(listener);
  };
};

export const useFieldSizeRevision = () =>
  useSyncExternalStore(
    subscribeFieldSizeRevision,
    () => fieldSizeRevision,
    () => 0,
  );
