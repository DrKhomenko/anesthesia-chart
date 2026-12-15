import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBackGuard, useSheetDraft, DraftBar } from './draftUi';

let openCount = 0;

/** Модальный слой на document.body, чтобы нижняя панель экрана не перекрывала лист и клавиатуру (особенно в Safari). */
export function Overlay({ className = 'ov', onClick, children, role = 'presentation', 'aria-label': ariaLabel, onBack, draft }: {
  className?: string;
  onClick?: (e: MouseEvent<HTMLDivElement>) => void;
  children: ReactNode;
  role?: string;
  'aria-label'?: string;
  /** Что сделать по жесту «назад». По умолчанию — то же, что касание фона; null — не перехватывать. */
  onBack?: (() => void) | null;
  /** Вести черновик ввода этого листа. По умолчанию — да, если это лист ввода (есть поля или клавиатура). */
  draft?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const close = onBack === null ? null : (onBack ?? (onClick ? () => onClick({} as MouseEvent<HTMLDivElement>) : null));
  useBackGuard(() => close?.(), !!close);
  const [sheet, setSheet] = useState<HTMLElement | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [title, setTitle] = useState('');
  useEffect(() => {
    openCount += 1;
    document.body.classList.add('sheet-open');
    return () => {
      openCount -= 1;
      if (openCount <= 0) {
        openCount = 0;
        document.body.classList.remove('sheet-open');
      }
    };
  }, []);
  useEffect(() => {
    const ov = ref.current;
    if (!ov || draft === false) return;
    const sh = ov.querySelector<HTMLElement>('[role="dialog"]') ?? ov.querySelector<HTMLElement>('.sheet');
    if (!sh || sh.classList.contains('qe-sheet')) return; // «Новая запись» ведёт свой черновик по состоянию формы
    const editable = sh.querySelector('input:not([type=file]), textarea, select, .qe-key, .qe-enum');
    if (!editable) return;
    const label = sh.getAttribute('aria-label') || sh.querySelector('.sh, .ttl, h2')?.textContent?.trim() || 'лист';
    const h = document.createElement('div');
    h.className = 'draftbar-host';
    const head = sh.querySelector(':scope > .shtitle, :scope > .sh, :scope > .grab');
    if (head) head.after(h); else sh.prepend(h);
    setSheet(sh); setTitle(label); setHost(h);
    // Портал React всплывает по дереву React до фона, а фон у части листов закрывает их. Гасим клик по строке черновика.
    const stop = (e: Event) => e.stopPropagation();
    h.addEventListener('click', stop);
    return () => { h.removeEventListener('click', stop); h.remove(); };
  }, [draft]);
  const sheetRef = useRef<HTMLElement | null>(null);
  sheetRef.current = sheet;
  const d = useSheetDraft(sheetRef as React.RefObject<HTMLElement | null>, title, !!sheet);
  return createPortal(
    <div ref={ref} className={className} onClick={onClick ? (e => { if ((e.target as HTMLElement).closest?.('.draftbar-host')) return; onClick(e); }) : undefined} role={role} aria-label={ariaLabel}>{children}
      {host && d.offer && createPortal(<DraftBar t={d.offer.t} pending onContinue={() => void d.cont()} onDelete={d.del} />, host)}
    </div>,
    document.body,
  );
}
