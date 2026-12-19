/**
 * Toasts transients (auto-dismiss) pour les issues asynchrones. Deux
 * genres : `error` (défaut — échecs : perte de connexion WS, échec de
 * rendu…) et `success` (action aboutie : copie, enregistrement, création).
 * Les erreurs de formulaire restent inline (Field/ErrorNotice).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export type ToastKind = 'error' | 'success';

export interface Toast {
  id: number;
  message: string;
  kind: ToastKind;
}

const AUTO_DISMISS_MS = 6000;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: number): void => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const push = useCallback(
    (message: string, kind: ToastKind = 'error'): void => {
      const id = nextId.current++;
      setToasts((current) => [...current.slice(-4), { id, message, kind }]);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), AUTO_DISMISS_MS),
      );
    },
    [dismiss],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  return { toasts, push, dismiss };
}

export function ToastStack({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  if (toasts.length === 0) return null;
  return (
    <div className="nb-toasts" aria-live="polite">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={toast.kind === 'success' ? 'nb-toast nb-toast--success' : 'nb-toast'}
          role={toast.kind === 'success' ? 'status' : 'alert'}
        >
          <span>{toast.message}</span>
          <button type="button" aria-label="Fermer" onClick={() => onDismiss(toast.id)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}