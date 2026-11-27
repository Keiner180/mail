"use client";

import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useRef,
} from "react";
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Info,
  X,
  Link2,
} from "lucide-react";

type ToastVariant = "success" | "error" | "warning" | "info";

interface ToastItem {
  id: string;
  variant: ToastVariant;
  title?: string;
  message: string;
}

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: "danger" | "warning" | "info";
}

export interface PromptDialogOptions {
  title: string;
  message?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmText?: string;
  cancelText?: string;
}

interface AlertContextValue {
  toast: {
    success: (message: string, title?: string) => void;
    error: (message: string, title?: string) => void;
    warning: (message: string, title?: string) => void;
    info: (message: string, title?: string) => void;
  };
  confirmDialog: (options: ConfirmDialogOptions) => Promise<boolean>;
  promptDialog: (options: PromptDialogOptions) => Promise<string | null>;
}

const AlertContext = createContext<AlertContextValue | null>(null);

export function useAlert(): AlertContextValue {
  const ctx = useContext(AlertContext);
  if (!ctx) {
    throw new Error("useAlert debe usarse dentro de AlertProvider");
  }
  return ctx;
}

const TOAST_STYLES: Record<
  ToastVariant,
  {
    border: string;
    iconBg: string;
    iconColor: string;
    titleDefault: string;
    Icon: React.ComponentType<{ className?: string }>;
  }
> = {
  success: {
    border: "border-emerald-200/90",
    iconBg: "bg-emerald-50",
    iconColor: "text-emerald-600",
    titleDefault: "Listo",
    Icon: CheckCircle2,
  },
  error: {
    border: "border-rose-200/90",
    iconBg: "bg-rose-50",
    iconColor: "text-rose-600",
    titleDefault: "Ocurrió un problema",
    Icon: XCircle,
  },
  warning: {
    border: "border-orange-200/90",
    iconBg: "bg-orange-50",
    iconColor: "text-orange-600",
    titleDefault: "Atención",
    Icon: AlertTriangle,
  },
  info: {
    border: "border-[#8FC4C2]/80",
    iconBg: "bg-[#15605A]/10",
    iconColor: "text-[#15605A]",
    titleDefault: "Información",
    Icon: Info,
  },
};

export function AlertProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<{
    options: ConfirmDialogOptions;
    resolve: (val: boolean) => void;
  } | null>(null);
  const [promptState, setPromptState] = useState<{
    options: PromptDialogOptions;
    value: string;
    resolve: (val: string | null) => void;
  } | null>(null);

  const promptInputRef = useRef<HTMLInputElement>(null);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (variant: ToastVariant, message: string, title?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [...prev.slice(-4), { id, variant, title, message }]);
      setTimeout(() => {
        dismissToast(id);
      }, 4500);
    },
    [dismissToast]
  );

  const toast = React.useMemo(
    () => ({
      success: (message: string, title?: string) => pushToast("success", message, title),
      error: (message: string, title?: string) => pushToast("error", message, title),
      warning: (message: string, title?: string) => pushToast("warning", message, title),
      info: (message: string, title?: string) => pushToast("info", message, title),
    }),
    [pushToast]
  );

  const confirmDialog = useCallback((options: ConfirmDialogOptions) => {
    return new Promise<boolean>((resolve) => {
      setConfirmState({ options, resolve });
    });
  }, []);

  const promptDialog = useCallback((options: PromptDialogOptions) => {
    return new Promise<string | null>((resolve) => {
      setPromptState({
        options,
        value: options.defaultValue ?? "",
        resolve,
      });
    });
  }, []);

  const closeConfirm = useCallback(
    (result: boolean) => {
      if (confirmState) {
        confirmState.resolve(result);
        setConfirmState(null);
      }
    },
    [confirmState]
  );

  const closePrompt = useCallback(
    (result: string | null) => {
      if (promptState) {
        promptState.resolve(result);
        setPromptState(null);
      }
    },
    [promptState]
  );

  useEffect(() => {
    if (promptState) {
      setTimeout(() => {
        promptInputRef.current?.focus();
        promptInputRef.current?.select();
      }, 20);
    }
  }, [promptState]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (confirmState) closeConfirm(false);
        else if (promptState) closePrompt(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmState, promptState, closeConfirm, closePrompt]);

  const confirmVariant = confirmState?.options.variant || "danger";

  return (
    <AlertContext.Provider value={{ toast, confirmDialog, promptDialog }}>
      {children}

      {/* Floating Toast Stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed top-4 right-4 z-[10000] flex flex-col gap-2.5 w-full max-w-sm pointer-events-none px-4 sm:px-0"
        >
          {toasts.map((item) => {
            const style = TOAST_STYLES[item.variant];
            const Icon = style.Icon;
            return (
              <div
                key={item.id}
                role="alert"
                className={`pointer-events-auto flex items-start gap-3 rounded-2xl bg-white/95 backdrop-blur-md p-3.5 shadow-xl border ${style.border} animate-in fade-in slide-in-from-top-2 duration-200`}
              >
                <div
                  className={`w-9 h-9 rounded-xl ${style.iconBg} ${style.iconColor} flex items-center justify-center flex-shrink-0`}
                >
                  <Icon className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0 pt-0.5">
                  <p className="text-xs font-bold text-slate-900 leading-tight">
                    {item.title || style.titleDefault}
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed break-words">
                    {item.message}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(item.id)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors flex-shrink-0"
                  aria-label="Cerrar alerta"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Custom Confirm Modal */}
      {confirmState && (
        <div
          onClick={() => closeConfirm(false)}
          className="fixed inset-0 z-[10001] bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl bg-white shadow-2xl border border-slate-200/80 p-6 animate-in zoom-in-95 duration-150"
          >
            <div className="flex items-start gap-4">
              <div
                className={`w-11 h-11 rounded-2xl flex items-center justify-center flex-shrink-0 ${
                  confirmVariant === "danger"
                    ? "bg-rose-50 text-rose-600"
                    : confirmVariant === "warning"
                    ? "bg-orange-50 text-orange-600"
                    : "bg-[#15605A]/10 text-[#15605A]"
                }`}
              >
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-base font-bold text-slate-900 leading-snug">
                  {confirmState.options.title}
                </h3>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed whitespace-pre-line">
                  {confirmState.options.message}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 mt-6">
              <button
                type="button"
                onClick={() => closeConfirm(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
              >
                {confirmState.options.cancelText || "Cancelar"}
              </button>
              <button
                type="button"
                onClick={() => closeConfirm(true)}
                className={`px-4 py-2 rounded-xl text-white text-xs font-bold shadow-sm transition-all ${
                  confirmVariant === "danger"
                    ? "bg-rose-600 hover:bg-rose-700"
                    : confirmVariant === "warning"
                    ? "bg-orange-500 hover:bg-orange-600"
                    : "bg-[#15605A] hover:bg-[#104c47]"
                }`}
              >
                {confirmState.options.confirmText || "Confirmar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom Prompt Modal */}
      {promptState && (
        <div
          onClick={() => closePrompt(null)}
          className="fixed inset-0 z-[10001] bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              closePrompt(promptState.value.trim() || null);
            }}
            className="w-full max-w-md rounded-3xl bg-white shadow-2xl border border-slate-200/80 p-6 animate-in zoom-in-95 duration-150"
          >
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-2xl bg-[#15605A]/10 text-[#15605A] flex items-center justify-center flex-shrink-0">
                <Link2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 leading-tight">
                  {promptState.options.title}
                </h3>
                {promptState.options.message && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    {promptState.options.message}
                  </p>
                )}
              </div>
            </div>

            <input
              ref={promptInputRef}
              type="text"
              value={promptState.value}
              onChange={(e) =>
                setPromptState((prev) =>
                  prev ? { ...prev, value: e.target.value } : null
                )
              }
              placeholder={promptState.options.placeholder || "https://..."}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#15605A]/25 focus:border-[#15605A] transition-all"
            />

            <div className="flex items-center justify-end gap-2.5 mt-5">
              <button
                type="button"
                onClick={() => closePrompt(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
              >
                {promptState.options.cancelText || "Cancelar"}
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#15605A] hover:bg-[#104c47] text-white text-xs font-bold shadow-sm transition-colors"
              >
                {promptState.options.confirmText || "Aceptar"}
              </button>
            </div>
          </form>
        </div>
      )}
    </AlertContext.Provider>
  );
}
