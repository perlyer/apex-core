interface BrandMarkProps {
  size?: number;
  boostActive?: boolean;
  className?: string;
}

export function BrandMark({
  size = 36,
  boostActive = false,
  className = "",
}: BrandMarkProps) {
  const accentColor = boostActive ? "#10B981" : "#3B82F6";

  return (
    <div
      style={{ width: size, height: size }}
      className={`relative shrink-0 rounded-[22%] border border-white/15 bg-[#0d0f16] overflow-hidden flex items-center justify-center shadow-inner ${className}`}
    >
      {/* Subtle architectural dot pattern */}
      <div
        className="absolute inset-0 opacity-45"
        style={{
          backgroundImage: "radial-gradient(rgba(255,255,255,0.22) 1px, transparent 1px)",
          backgroundSize: `${Math.max(5, Math.round(size * 0.17))}px ${Math.max(5, Math.round(size * 0.17))}px`,
        }}
      />
      {/* Subtle ambient glow behind the accent square */}
      <div
        className="absolute -top-1 -right-1 rounded-full blur-md opacity-45 transition-colors duration-300"
        style={{
          width: size * 0.65,
          height: size * 0.65,
          backgroundColor: accentColor,
        }}
      />
      {/* 4 clean squares (3 neutral + 1 accent) */}
      <svg
        viewBox="0 0 32 32"
        className="relative z-10"
        style={{ width: size * 0.6, height: size * 0.6 }}
        aria-hidden="true"
      >
        <rect x="3" y="3" width="11.5" height="11.5" rx="3" fill="#DFE4F0" />
        <rect
          x="17.5"
          y="3"
          width="11.5"
          height="11.5"
          rx="3"
          fill={accentColor}
          className="transition-colors duration-300"
        />
        <rect x="3" y="17.5" width="11.5" height="11.5" rx="3" fill="#DFE4F0" />
        <rect x="17.5" y="17.5" width="11.5" height="11.5" rx="3" fill="#DFE4F0" />
      </svg>
    </div>
  );
}

export function GitHubIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
      />
    </svg>
  );
}
