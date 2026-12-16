import { useEffect, useState } from 'react';
import { Moon, Sun, Calendar, Menu } from 'lucide-react';
import { useTheme } from '../../../hooks/useTheme';
import NotificationBell from '../../../components/ui/NotificationBell';

interface AdminHeaderProps {
  onOpenMobileMenu?: () => void;
}

export default function AdminHeader({ onOpenMobileMenu }: AdminHeaderProps) {
  const [time, setTime] = useState('');
  const { isDark, toggleTheme } = useTheme();

  useEffect(() => {
    // Clock
    const updateClock = () => {
      const now = new Date();
      const timeString = now.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const dateString = now.toLocaleDateString('vi-VN', { weekday: 'short', day: 'numeric', month: 'numeric' });
      setTime(`${dateString} - ${timeString}`);
    };
    const timer = setInterval(updateClock, 1000);
    updateClock();

    return () => clearInterval(timer);
  }, []);

  return (
    <header className="flex justify-between md:justify-end items-center gap-3 mb-6 md:mb-8">
      {onOpenMobileMenu && (
        <button
          type="button"
          onClick={onOpenMobileMenu}
          className="md:hidden w-10 h-10 bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer shrink-0"
          aria-label="Mở menu quản trị"
        >
          <Menu className="w-5 h-5" />
        </button>
      )}
      <div className="flex items-center gap-2.5 sm:gap-4 ml-auto">
        {/* Dark Mode Toggle */}
        <button
          type="button"
          onClick={toggleTheme}
          aria-label="Đổi giao diện sáng/tối"
          className="w-10 h-10 bg-white dark:bg-slate-800 rounded-full border border-slate-200 dark:border-slate-700 shadow-sm flex items-center justify-center cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700 transition shrink-0"
        >
          {isDark ? (
            <Sun className="w-5 h-5 text-yellow-500" />
          ) : (
            <Moon className="w-5 h-5 text-slate-600 dark:text-slate-400" />
          )}
        </button>

        <div className="hidden sm:flex bg-white dark:bg-slate-800 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm items-center gap-2.5">
          <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
          <span className="text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 font-mono whitespace-nowrap">
            {time}
          </span>
        </div>

        <NotificationBell />
      </div>
    </header>
  );
}
