import React, { createContext, useContext, useState, useCallback } from 'react';
import { CheckCircle2, AlertCircle, AlertTriangle, Info, X } from 'lucide-react';
import { getQuotaExceededFlag } from '../utils/firebase';

export type ToastType = 'success' | 'error' | 'warning' | 'info';

export interface ToastOptions {
  onClick?: () => void;
  actionLabel?: string;
  durationMs?: number;
}

interface ToastItem {
  id: string;
  message: string;
  type: ToastType;
  onClick?: () => void;
  actionLabel?: string;
}

interface ToastContextType {
  showToast: (message: string, type?: ToastType, options?: ToastOptions) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const removeToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const showToast = useCallback((message: string, type: ToastType = 'info', options?: ToastOptions) => {
    const id = Math.random().toString(36).substring(2, 9);
    const isQuota = getQuotaExceededFlag();
    const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
    const saveMode = (isQuota || !isOnline) ? 'Local Saved ✓' : 'Cloud Saved ✓';
    const finalMessage = message.includes('Saved') || type === 'error' || type === 'warning' ? message : `${message} · ${saveMode}`;
    setToasts(prev => [
      ...prev,
      {
        id,
        message: finalMessage,
        type,
        onClick: options?.onClick,
        actionLabel: options?.actionLabel,
      },
    ]);

    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, options?.durationMs ?? 3200);
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
        {toasts.map(toast => {
          let bg = 'bg-slate-900 text-white border-slate-700';
          let icon = <Info className="w-4 h-4 text-blue-400 shrink-0" />;

          if (toast.type === 'success') {
            bg = 'bg-slate-900 text-white border-emerald-500/40';
            icon = <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
          } else if (toast.type === 'error') {
            bg = 'bg-rose-950 text-white border-rose-600/40';
            icon = <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />;
          } else if (toast.type === 'warning') {
            bg = 'bg-amber-950 text-white border-amber-600/40';
            icon = <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />;
          }

          return (
            <div
              key={toast.id}
              onClick={
                toast.onClick
                  ? () => {
                      toast.onClick?.();
                      removeToast(toast.id);
                    }
                  : undefined
              }
              className={`pointer-events-auto flex items-center justify-between gap-2.5 p-3.5 rounded-xl border shadow-xl transition-all duration-200 animate-in slide-in-from-bottom-2 ${bg} ${
                toast.onClick ? 'cursor-pointer hover:brightness-110 active:scale-[0.99]' : ''
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {icon}
                <p className="text-xs font-medium leading-tight truncate">{toast.message}</p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {toast.onClick && (
                  <span className="px-2 py-0.5 rounded-md bg-white text-rose-950 text-[10px] font-black uppercase tracking-tight">
                    {toast.actionLabel || 'Dekhein'}
                  </span>
                )}
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation();
                    removeToast(toast.id);
                  }}
                  className="text-slate-400 hover:text-white p-0.5 rounded transition cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export const useToast = () => {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
};
