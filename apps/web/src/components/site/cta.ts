// Phase 11 — B4: button classes usable from server components (the ui kit's buttonVariants lives in a client module).
const base = 'inline-flex shrink-0 select-none items-center justify-center gap-2 rounded-md font-medium whitespace-nowrap transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
const variants = {
  primary: 'bg-primary text-primary-fg hover:bg-primary-hover',
  secondary: 'border border-border-strong bg-surface text-fg hover:bg-surface-2',
  ghost: 'text-fg-muted hover:bg-surface-2 hover:text-fg',
} as const;
const sizes = { sm: 'h-8 px-3 text-ui', md: 'h-10 px-4 text-sm', lg: 'h-11 px-5 text-base' } as const;
export function btn(variant: keyof typeof variants = 'primary', size: keyof typeof sizes = 'md', extra = ''): string {
  return `${base} ${variants[variant]} ${sizes[size]} ${extra}`.trim();
}
