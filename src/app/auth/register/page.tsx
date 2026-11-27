"use client";

import { useState } from "react";
import Link from "next/link";
import { Mail, Lock, User, ArrowRight, AlertCircle, CheckCircle2, Check } from "lucide-react";
import {
  validatePersonName,
  validateEmailFormatStrict,
  validatePasswordStrength,
  getPasswordChecks,
} from "@/lib/security/validators";

export default function RegisterPage() {
  const [name, setName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pwdChecks = getPasswordChecks(password);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const nameCheck = validatePersonName(name, "Nombre");
    if (!nameCheck.valid) {
      setError(nameCheck.error || "Nombre inválido.");
      return;
    }

    const lastNameCheck = validatePersonName(lastName, "Apellido");
    if (!lastNameCheck.valid) {
      setError(lastNameCheck.error || "Apellido inválido.");
      return;
    }

    const emailCheck = validateEmailFormatStrict(email);
    if (!emailCheck.valid) {
      setError(emailCheck.error || "Correo electrónico inválido.");
      return;
    }

    if (password !== confirmPassword) {
      setError("Las contraseñas no coinciden.");
      return;
    }

    const pwdStrength = validatePasswordStrength(password, {
      email: emailCheck.email,
      name: nameCheck.value,
      lastName: lastNameCheck.value,
    });
    if (!pwdStrength.valid) {
      setError(pwdStrength.error || "La contraseña no cumple con los requisitos de seguridad.");
      return;
    }

    setLoading(true);

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: nameCheck.value,
          lastName: lastNameCheck.value,
          email: emailCheck.email,
          password,
          confirmPassword,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Error al registrar usuario");
      }

      window.location.replace("/mail");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error inesperado";
      setError(msg);
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[#f6f8fc]">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-gray-200/80 p-8">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-blue-50 text-blue-600 mb-3 shadow-inner">
            <Mail className="w-7 h-7" />
          </div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Crear Cuenta</h1>
          <p className="text-sm text-gray-500 mt-1">
            Registro con validación de correo real y contraseña segura
          </p>
        </div>

        {error && (
          <div className="mb-6 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5 text-red-500" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wider mb-1.5">
                Nombre
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={60}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Juan"
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-gray-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wider mb-1.5">
                Apellido
              </label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="Pérez"
                className="w-full px-3 py-2.5 rounded-xl border border-gray-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wider mb-1.5">
              Correo Electrónico Real
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-gray-400 absolute left-3.5 top-3.5" />
              <input
                type="email"
                required
                maxLength={254}
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="tu.correo@gmail.com"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-gray-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
              />
            </div>
            <p className="text-[11px] text-gray-400 mt-1">
              Verificamos que el dominio exista y no sea temporal.
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wider mb-1.5">
              Contraseña Segura
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-gray-400 absolute left-3.5 top-3.5" />
              <input
                type="password"
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Mínimo 8 caracteres"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-gray-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
              />
            </div>

            {password.length > 0 && (
              <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-[11px] bg-gray-50 p-2.5 rounded-xl border border-gray-100">
                <div className={`flex items-center gap-1.5 ${pwdChecks.minLength ? "text-emerald-700 font-medium" : "text-gray-400"}`}>
                  <Check className="w-3.5 h-3.5" />
                  <span>8+ caracteres</span>
                </div>
                <div className={`flex items-center gap-1.5 ${pwdChecks.hasUpper ? "text-emerald-700 font-medium" : "text-gray-400"}`}>
                  <Check className="w-3.5 h-3.5" />
                  <span>1 mayúscula (A-Z)</span>
                </div>
                <div className={`flex items-center gap-1.5 ${pwdChecks.hasLower ? "text-emerald-700 font-medium" : "text-gray-400"}`}>
                  <Check className="w-3.5 h-3.5" />
                  <span>1 minúscula (a-z)</span>
                </div>
                <div className={`flex items-center gap-1.5 ${pwdChecks.hasNumber ? "text-emerald-700 font-medium" : "text-gray-400"}`}>
                  <Check className="w-3.5 h-3.5" />
                  <span>1 número (0-9)</span>
                </div>
                <div className={`flex items-center gap-1.5 col-span-2 ${pwdChecks.hasSpecial && pwdChecks.noSpaces ? "text-emerald-700 font-medium" : "text-gray-400"}`}>
                  <Check className="w-3.5 h-3.5" />
                  <span>1 símbolo especial (!@#$...) y sin espacios</span>
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wider mb-1.5">
              Confirmar Contraseña
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-gray-400 absolute left-3.5 top-3.5" />
              <input
                type="password"
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repite tu contraseña"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-gray-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full mt-3 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium text-sm flex items-center justify-center gap-2 shadow-sm transition-all disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {loading ? (
              <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            ) : (
              <>
                <span>Registrarme</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>

        <div className="mt-8 pt-6 border-t border-gray-100 text-center text-sm text-gray-600">
          ¿Ya tienes una cuenta?{" "}
          <Link
            href="/auth/login"
            className="font-semibold text-blue-600 hover:text-blue-700 hover:underline"
          >
            Inicia sesión
          </Link>
        </div>
      </div>
    </div>
  );
}
