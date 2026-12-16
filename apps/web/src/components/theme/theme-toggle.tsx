'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { Button } from '../ui/button';

export type ThemeMode = 'light' | 'dark' | 'system';

function applyThemeClass(mode: ThemeMode) {
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  if (mode === 'light') {
    root.classList.add('light');
  } else if (mode === 'dark') {
    root.classList.add('dark');
  } else {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    root.classList.add(prefersDark ? 'dark' : 'light');
  }
}

export function ThemeToggle({ initialTheme = 'system' }: { initialTheme?: ThemeMode }) {
  const [theme, setTheme] = useState<ThemeMode>(initialTheme);

  useEffect(() => {
    if (theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyThemeClass('system');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [theme]);

  const cycleTheme = () => {
    const order: ThemeMode[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(theme) + 1) % order.length] ?? 'system';
    setTheme(next);
    document.cookie = `sidomni_theme=${next}; path=/; max-age=31536000; SameSite=Lax`;
    applyThemeClass(next);
  };

  const Icon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;
  const label = `Theme: ${theme}`;

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={cycleTheme}
      aria-label={`${theme} — switch theme`}
      title={label}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      <span className="hidden sm:inline capitalize">{theme}</span>
    </Button>
  );
}
