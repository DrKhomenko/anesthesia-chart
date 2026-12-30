import { useEffect, useRef, useState } from 'react';
import { Overlay } from './overlay';

export function useGasConfirmation() {
  const [message, setMessage] = useState<string | null>(null);
  const resolver = useRef<((replace: boolean) => void) | null>(null);
  const answer = (replace: boolean) => {
    const resolve = resolver.current;
    resolver.current = null;
    setMessage(null);
    resolve?.(replace);
  };
  useEffect(() => () => {
    resolver.current?.(false);
    resolver.current = null;
  }, []);
  const ask = (text: string) => new Promise<boolean>(resolve => {
    resolver.current?.(false);
    resolver.current = resolve;
    setMessage(text);
  });
  const dialog = message ? (
    <Overlay className="ov center" onBack={() => answer(false)} draft={false}>
      <div className="sheet" role="alertdialog" aria-modal="true" aria-label={message}
        onClick={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); answer(false); } }}
        style={{ borderRadius: 20, gap: 16, padding: 20 }}>
        <div style={{ color: 'var(--txt)', fontSize: 18, fontWeight: 600 }}>{message}</div>
        <div style={{ display: 'flex', gap: 12 }}>
          <button type="button" className="btn sec" autoFocus style={{ flex: 1, minHeight: 44 }} onClick={() => answer(false)}>Отмена</button>
          <button type="button" className="btn pri" style={{ flex: 1, minHeight: 44 }} onClick={() => answer(true)}>Заменить</button>
        </div>
      </div>
    </Overlay>
  ) : null;
  return { ask, dialog };
}
