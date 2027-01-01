export function Tako({ size = 32 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} className="icon-tako" viewBox="0 0 40 40">
      <path
        fill="currentColor"
        d="M5 18C5 8 12 3 20 3s15 5 15 15v5c0 3 1 4 3 6 2 3-2 7-6 4l-3-4 1 4c1 5-6 6-7 1l-1-5h-4l-1 5c-1 5-8 4-7-1l1-4-3 4c-4 3-8-1-6-4 2-2 3-3 3-6z"
      />
      <g fill="white">
        <rect x="11" y="14" width="6" height="9" rx="3" />
        <rect x="23" y="14" width="6" height="9" rx="3" />
      </g>
    </svg>
  );
}
