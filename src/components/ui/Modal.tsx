"use client";

import { useEffect } from "react";

/** In-page dialog for the admin screens, instead of the native prompt()/confirm(). */
export default function Modal({
  titleId,
  title,
  onClose,
  children,
  footer,
}: {
  titleId: string;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  // Callers pass a stable (useCallback'd) onClose, so the key listener is bound
  // once per open dialog rather than on every keystroke in it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="bg-white rounded-xl shadow-xl w-full max-w-md">
        <div className="px-6 py-5">
          <h2 id={titleId} className="text-lg font-semibold mb-2">
            {title}
          </h2>
          {children}
        </div>
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-gray-200 bg-gray-50 rounded-b-xl">{footer}</div>
      </div>
    </div>
  );
}
