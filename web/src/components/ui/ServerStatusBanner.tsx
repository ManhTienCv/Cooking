import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, X } from 'lucide-react';
import { API_STATUS_EVENT, type ApiServerStatusDetail } from '../../lib/api';

export default function ServerStatusBanner() {
  const [status, setStatus] = useState<ApiServerStatusDetail | null>(null);

  useEffect(() => {
    const onStatus = (e: Event) => {
      const detail = (e as CustomEvent<ApiServerStatusDetail>).detail;
      if (!detail) return;
      if (detail.state === 'online') {
        setStatus(null);
      } else {
        setStatus(detail);
      }
    };
    window.addEventListener(API_STATUS_EVENT, onStatus);
    return () => window.removeEventListener(API_STATUS_EVENT, onStatus);
  }, []);

  if (!status || status.state === 'online') return null;

  const isWaking = status.state === 'waking';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-4 left-4 right-4 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:max-w-xl z-[9998] flex items-center gap-3 rounded-2xl border px-4 py-3 shadow-xl backdrop-blur-md transition-all ${
        isWaking
          ? 'border-sky-200/90 bg-white/95 text-slate-800 dark:border-sky-800/60 dark:bg-slate-900/95 dark:text-slate-100'
          : 'border-amber-300/80 bg-amber-50/95 text-amber-950 dark:border-amber-700/60 dark:bg-slate-900/95 dark:text-amber-200'
      }`}
    >
      {isWaking ? (
        <Loader2 className="h-5 w-5 shrink-0 animate-spin text-sky-600 dark:text-sky-400" />
      ) : (
        <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
      )}
      <p className="flex-1 text-xs sm:text-sm font-medium leading-snug">
        {status.message ||
          'Máy chủ đang khởi động lại, vui lòng chờ khoảng 20–30 giây ở lần tải đầu tiên...'}
      </p>
      {!isWaking && (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-700 transition-colors shrink-0 cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Thử lại
        </button>
      )}
      <button
        type="button"
        onClick={() => setStatus(null)}
        aria-label="Đóng thông báo"
        className={`rounded-lg p-1 cursor-pointer ${
          isWaking
            ? 'text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            : 'text-amber-700/70 hover:bg-amber-200/50 dark:text-amber-300/70 dark:hover:bg-slate-800'
        }`}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
