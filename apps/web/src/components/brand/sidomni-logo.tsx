import React from 'react';

interface SidOmniLogoProps {
  variant?: 'full' | 'icon';
  surface?: 'light' | 'dark';
  className?: string;
}

export function SidOmniLogo({
  variant = 'full',
  surface = 'light',
  className = '',
}: SidOmniLogoProps) {
  if (variant === 'icon') {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 100 100"
        role="img"
        aria-label="SidOmni"
        className={className}
      >
        <defs>
          <linearGradient id="sidomni-mint-icon" x1="0" y1="1" x2="1" y2="0">
            <stop stopColor="#047857" />
            <stop offset="1" stopColor="#34D399" />
          </linearGradient>
        </defs>
        <path
          d="M78 14C52 10 18 27 18 45c0 14 19 17 39 22l15-16C51 46 35 44 35 37c0-8 21-16 40-17Z"
          fill="url(#sidomni-mint-icon)"
        />
        <path
          d="M22 86c26 4 60-13 60-31 0-14-19-17-39-22L28 49c21 5 37 7 37 14 0 8-21 16-40 17Z"
          fill="#34D399"
        />
      </svg>
    );
  }

  const wordmarkLead = surface === 'dark' ? '#F6F8F7' : '#151918';
  const wordmarkAccent = surface === 'dark' ? '#34D399' : '#047857';

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 400 100"
      role="img"
      aria-label="SidOmni"
      className={className}
    >
      <defs>
        <linearGradient id="sidomni-mint-full" x1="0" y1="1" x2="1" y2="0">
          <stop stopColor="#047857" />
          <stop offset="1" stopColor="#34D399" />
        </linearGradient>
      </defs>
      <g>
        <path
          d="M78 14C52 10 18 27 18 45c0 14 19 17 39 22l15-16C51 46 35 44 35 37c0-8 21-16 40-17Z"
          fill="url(#sidomni-mint-full)"
        />
        <path
          d="M22 86c26 4 60-13 60-31 0-14-19-17-39-22L28 49c21 5 37 7 37 14 0 8-21 16-40 17Z"
          fill="#34D399"
        />
      </g>
      <text
        x="106"
        y="69"
        fontFamily="var(--font-geist-sans), Geist, Arial, sans-serif"
        fontSize="57"
        fontWeight="700"
        letterSpacing="-2"
        fill={wordmarkLead}
      >
        Sid<tspan fill={wordmarkAccent}>Omni</tspan>
      </text>
    </svg>
  );
}
