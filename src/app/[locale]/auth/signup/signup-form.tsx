"use client";

import { useEffect, useRef, useState } from "react";
import { signIn } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Link, useRouter } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import { signUpCallbackUrl } from "@/lib/callback-url";
import { trackActivation } from "@/lib/activation-events";
import { OAuthButtons } from "@/components/auth/OAuthButtons";

export default function SignUpForm({ appleAvailable }: { appleAvailable: boolean }) {
  const t = useTranslations("Auth");
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const callback = signUpCallbackUrl(searchParams.get("callbackUrl"));
  const signInHref = { pathname: "/auth/signin", query: { callbackUrl: callback } };
  const absoluteCallback = locale === routing.defaultLocale ? callback : `/${locale}${callback}`;

  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [needsSignIn, setNeedsSignIn] = useState<"existing" | "created" | null>(null);
  const [loading, setLoading] = useState(false);

  const recovery = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Keep recovery links in view above the keyboard or consent banner.
    if (needsSignIn) recovery.current?.scrollIntoView({ block: "center" });
  }, [needsSignIn]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || needsSignIn) return;
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });

      if (res.status === 409) {
        setNeedsSignIn("existing");
        setLoading(false);
        return;
      }
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || t("registrationFailed"));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t("somethingWentWrong"));
      setLoading(false);
      return;
    }

    // The account now exists even if automatic sign-in fails.
    trackActivation("sign_up");
    const login = await signIn("credentials", {
      email: form.email, password: form.password, redirect: false,
    }).catch(() => null);
    if (!login?.ok || login.error) {
      setNeedsSignIn("created");
      setLoading(false);
      return;
    }
    router.push(callback);
    router.refresh();
  };

  const input =
    "w-full px-3 py-2.5 border border-gray-300 rounded-lg text-sm focus:border-purple-400 focus:ring-2 focus:ring-purple-100 outline-none";

  return (
    <div className="max-w-sm mx-auto px-4 py-4 sm:py-16">
      <div className="text-center mb-2 sm:mb-8">
        <span className="hidden text-4xl sm:inline" aria-hidden>🐙</span>
        <h1 className="text-2xl font-bold sm:mt-3">{t("signUpTitle")}</h1>
        <p className="text-sm text-gray-600 mt-2">
          {t("haveAccount")}{" "}
          <Link href={signInHref} className="font-medium text-purple-700 hover:underline">
            {t("signInLink")}
          </Link>
        </p>
      </div>

      <OAuthButtons appleAvailable={appleAvailable} callbackUrl={absoluteCallback} mode="signup" />

      <div className="relative mb-2 sm:mb-6">
        <div className="absolute inset-0 flex items-center">
          <div className="w-full border-t border-gray-200" />
        </div>
        <div className="relative flex justify-center">
          <span className="bg-white px-3 text-xs text-gray-500">{t("or")}</span>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-2 sm:space-y-4">
        <div>
          <label htmlFor="name" className="sr-only">{t("name")}</label>
          <input id="name" type="text" required maxLength={120} autoComplete="name" placeholder={t("name")} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={input} />
        </div>
        <div>
          <label htmlFor="email" className="sr-only">{t("email")}</label>
          <input
            id="email"
            type="email"
            required
            maxLength={200}
            autoComplete="email"
            placeholder={t("email")}
            value={form.email}
            onChange={(e) => {
              setNeedsSignIn(null);
              setForm({ ...form, email: e.target.value });
            }}
            className={input}
          />
        </div>
        <div>
          <label htmlFor="password" className="sr-only">{t("password")}</label>
          <input id="password" type="password" required minLength={8} maxLength={200} autoComplete="new-password" placeholder={t("passwordHint")} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} className={input} />
        </div>

        {error && (
          <p role="alert" className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg">
            {error}
          </p>
        )}

        {needsSignIn && (
          <div ref={recovery} role="alert" className="rounded-lg bg-purple-50 p-3 text-sm text-gray-800">
            <p>{needsSignIn === "existing" ? t("emailInUse") : t("accountCreatedSignIn")}</p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <Link href={signInHref} className="rounded-full bg-purple-600 px-4 py-2 font-medium text-white hover:bg-purple-700">
                {t("signInLink")}
              </Link>
              <Link href={{ pathname: "/auth/forgot", query: { callbackUrl: callback } }} className="text-purple-700 underline">
                {t("forgotPassword")}
              </Link>
            </div>
          </div>
        )}

        {!needsSignIn && (
          <button
            type="submit"
            disabled={loading}
            className="w-full bg-purple-600 text-white py-2.5 rounded-lg text-sm font-medium hover:bg-purple-700 disabled:opacity-50 transition-colors"
          >
            {loading ? t("creatingAccount") : t("createAccount")}
          </button>
        )}
      </form>
    </div>
  );
}
