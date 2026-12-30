import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, isTauriRuntime } from "./tauri";

export type ThemeMode = "system" | "dark" | "light";
type ResolvedTheme = "dark" | "light";
export type SurfaceMaterial = "acrylic" | "mica" | "solid";

const THEME_STORAGE_KEY = "apexcore_theme";
const MATERIAL_STORAGE_KEY = "apexcore_material";

function isThemeMode(value: string | null): value is ThemeMode {
  return value === "system" || value === "dark" || value === "light";
}

function isSurfaceMaterial(value: string | null): value is SurfaceMaterial {
  return value === "acrylic" || value === "mica" || value === "solid";
}

function readStoredThemeMode(): ThemeMode {
  if (typeof window === "undefined") return "system";
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemeMode(raw) ? raw : "system";
  } catch {
    return "system";
  }
}

function readStoredMaterial(): SurfaceMaterial {
  if (typeof window === "undefined") return "acrylic";
  try {
    const raw = window.localStorage.getItem(MATERIAL_STORAGE_KEY);
    return isSurfaceMaterial(raw) ? raw : "acrylic";
  } catch {
    return "acrylic";
  }
}

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "dark";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function resolveThemeMode(mode: ThemeMode): ResolvedTheme {
  return mode === "system" ? getSystemTheme() : mode;
}

function mapMaterialToBackend(material: SurfaceMaterial): string {
  if (material === "mica") return "mica_alt";
  return material;
}

function applyAppearanceToDocument(
  mode: ThemeMode,
  material: SurfaceMaterial
): ResolvedTheme {
  const resolved = resolveThemeMode(mode);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.dataset.themeMode = mode;
    root.dataset.material = material;
    root.dataset.runtime = isTauriRuntime() ? "tauri" : "browser";
    root.classList.toggle("dark", resolved === "dark");
    root.style.colorScheme = resolved;
  }
  return resolved;
}

export function initThemeBeforePaint(): ResolvedTheme {
  return applyAppearanceToDocument(readStoredThemeMode(), readStoredMaterial());
}

interface ThemeContextValue {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  material: SurfaceMaterial;
  setMode: (mode: ThemeMode) => void;
  cycleMode: () => void;
  setMaterial: (material: SurfaceMaterial) => void;
  cycleMaterial: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: "system",
  resolved: "dark",
  material: "acrylic",
  setMode: () => {},
  cycleMode: () => {},
  setMaterial: () => {},
  cycleMaterial: () => {},
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => readStoredThemeMode());
  const [material, setMaterialState] = useState<SurfaceMaterial>(() => readStoredMaterial());
  const [resolved, setResolved] = useState<ResolvedTheme>(() =>
    applyAppearanceToDocument(readStoredThemeMode(), readStoredMaterial())
  );
  const appearanceReqSeqRef = useRef(0);

  const setMode = useCallback(
    (next: ThemeMode) => {
      setModeState(next);
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // ignore storage failures in restricted contexts
      }
      setResolved(applyAppearanceToDocument(next, material));
    },
    [material]
  );

  const setMaterial = useCallback(
    (next: SurfaceMaterial) => {
      setMaterialState(next);
      try {
        window.localStorage.setItem(MATERIAL_STORAGE_KEY, next);
      } catch {
        // ignore storage failures in restricted contexts
      }
      setResolved(applyAppearanceToDocument(mode, next));
    },
    [mode]
  );

  const cycleMode = useCallback(() => {
    setMode(mode === "system" ? "dark" : mode === "dark" ? "light" : "system");
  }, [mode, setMode]);

  const cycleMaterial = useCallback(() => {
    setMaterial(material === "acrylic" ? "mica" : material === "mica" ? "solid" : "acrylic");
  }, [material, setMaterial]);

  useEffect(() => {
    const nextResolved = applyAppearanceToDocument(mode, material);
    setResolved(nextResolved);

    if (mode !== "system" || typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      setResolved(applyAppearanceToDocument("system", material));
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [mode, material]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    const seq = ++appearanceReqSeqRef.current;
    void api
      .setWindowAppearance(resolved, mapMaterialToBackend(material))
      .then((applied) => {
        if (cancelled || seq !== appearanceReqSeqRef.current) return;
        if (typeof applied !== "string") return;
        const normalized = applied === "mica_alt" ? "mica" : applied;
        if (isSurfaceMaterial(normalized) && typeof document !== "undefined") {
          const root = document.documentElement;
          if (root.dataset.material !== normalized) {
            root.dataset.material = normalized;
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [resolved, material]);

  const value = useMemo<ThemeContextValue>(
    () => ({ mode, resolved, material, setMode, cycleMode, setMaterial, cycleMaterial }),
    [mode, resolved, material, setMode, cycleMode, setMaterial, cycleMaterial]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
