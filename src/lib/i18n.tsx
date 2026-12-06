import { createContext, useContext, type ReactNode } from "react";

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
  lang: "ru",
  isEn: false,
  t: (_en, ru) => ru,
});

export function LanguageProvider({
  lang,
  children,
}: {
  lang: AppLang;
  children: ReactNode;
}) {
  const isEn = lang === "en";
  return (
    <LanguageContext.Provider
      value={{
        lang,
        isEn,
        t: (en, ru) => (isEn ? en : ru),
      }}
    >
      {children}
    </LanguageContext.Provider>
  );
}

export function useLang(): LanguageContextValue {
  return useContext(LanguageContext);
}
