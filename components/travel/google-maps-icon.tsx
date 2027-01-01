export function GoogleMapsIcon({ className }: { className?: string }) {
  return (
    <svg className={className} width="24" height="24" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <circle cx="16" cy="16" r="16" fill="#fff" />
      <path fill="#34A853" d="M7 13a9 9 0 1 1 18 0c0 5-5.4 8.6-7.4 14a1.7 1.7 0 0 1-3.2 0C12.4 21.6 7 18 7 13Z" />
      <path fill="#4285F4" d="M7 13a9 9 0 0 1 9-9l5 1.5-12.6 12A9 9 0 0 1 7 13Z" />
      <path fill="#EA4335" d="M9.6 6.7A9 9 0 0 1 21 5.5L16 13Z" />
      <path fill="#FBBC04" d="M8.3 17.3 20.8 5.4a9 9 0 0 1 3.6 4.3L11.7 22a40 40 0 0 1-3.4-4.7Z" />
      <circle cx="16" cy="13" r="3.6" fill="#fff" />
    </svg>
  );
}
