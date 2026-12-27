import { createContext, useContext, useMemo, type ReactNode } from "react";

export type AppLang = "en" | "ru";

export function resolveAppLang(setting?: string | null): AppLang {
  const norm = setting?.trim().toLowerCase();
  if (norm === "en") return "en";
  if (norm === "ru") return "ru";
  if (typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("ru")) {
    return "ru";
  }
  return "en";
}

interface LanguageContextValue {
  lang: AppLang;
  isEn: boolean;
  t: (en: string, ru: string) => string;
}

const LanguageContext = createContext<LanguageContextValue>({
  lang: "en",
  isEn: true,
  t: (en, _ru) => en,
});

export function LanguageProvider({
  lang,
  children,
}: {
  lang: AppLang;
  children: ReactNode;
}) {
  const value = useMemo<LanguageContextValue>(() => {
    const isEn = lang === "en";
    return {
      lang,
      isEn,
      t: (en, ru) => (isEn ? en : ru),
    };
  }, [lang]);

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLang(): LanguageContextValue {
  return useContext(LanguageContext);
}
