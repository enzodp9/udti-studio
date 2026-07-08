"use client";

import { useState, useRef, useEffect } from "react";
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Tablet,
  X,
} from "lucide-react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

// Extracts the actual component code from raw model output,
// stripping fences, prose before the first code token, and trailing prose.
function extractCode(raw: string): string {
  const text = raw
    .replace(/```(?:jsx|tsx|js|ts|javascript|typescript)?\n?/g, "")
    .replace(/```/g, "");

  const lines = text.split("\n");

  let startIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (
      /^(import|export|function|const|let|var|class)\b/.test(line) ||
      (line.startsWith("<") && line.length > 1)
    ) {
      startIdx = i;
      break;
    }
  }
  if (startIdx === -1) return text.trim();

  let endIdx = lines.length - 1;
  for (let i = lines.length - 1; i >= startIdx; i--) {
    const line = lines[i].trim();
    if (line && /[};)>]$/.test(line)) {
      endIdx = i;
      break;
    }
  }

  return lines.slice(startIdx, endIdx + 1).join("\n").trim();
}

// Scans the code for PascalCase JSX tags that are not defined locally and not yet
// in the lucide-react import, and adds them. This catches the common model mistake
// of using a new icon in a SEARCH/REPLACE block without updating the import line.
function fixLucideImports(code: string): string {
  // All PascalCase JSX usages: <Foo or <Foo> or <Foo />
  const used = new Set<string>();
  for (const [, name] of code.matchAll(/<([A-Z][a-zA-Z0-9]+)[\s/>]/g)) used.add(name);

  // Locally defined identifiers (components, consts, classes)
  const defined = new Set<string>();
  for (const [, name] of code.matchAll(
    /(?:function|const|class|let|var)\s+([A-Z][a-zA-Z0-9]+)/g
  ))
    defined.add(name);

  // Current lucide imports
  const lucideRe = /import\s*\{([^}]+)\}\s*from\s*['"]lucide-react['"]/;
  const lucideMatch = code.match(lucideRe);
  const currentImports = lucideMatch
    ? lucideMatch[1].split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  const importSet = new Set(currentImports);

  // React built-ins and lucide TYPE exports look like components but must never be
  // injected into the lucide import: LucideIcon/LucideProps are types, not components,
  // and importing them throws "does not provide an export named 'LucideIcon'".
  const NON_ICON = new Set([
    "React", "Fragment", "Suspense", "StrictMode", "Profiler",
    "Component", "PureComponent",
    "LucideIcon", "LucideProps", "IconProps",
  ]);

  // Undefined PascalCase tags → assume they're lucide icons (only external lib allowed)
  const toAdd = [...used].filter(
    (n) => !defined.has(n) && !importSet.has(n) && !NON_ICON.has(n)
  );
  if (!toAdd.length) return code;

  const allImports = [...importSet, ...toAdd].sort().join(", ");
  const newLine = `import { ${allImports} } from 'lucide-react'`;

  if (lucideMatch) return code.replace(lucideRe, newLine);

  // No lucide import yet — insert after the react import, or at the top
  return code.replace(
    /^(import\s+.+from\s+['"]react['"][^\n]*)/m,
    (reactLine) => `${reactLine}\n${newLine}`
  );
}

// Built-in React hooks. If the model calls one bare (not via React.useX) without
// importing it, the preview throws "useState is not defined" — a wasted 3-min reroll.
// We add the missing names to the existing `from 'react'` import, or prepend a new one.
const REACT_HOOKS = [
  "useState", "useEffect", "useLayoutEffect", "useRef", "useMemo", "useCallback",
  "useReducer", "useContext", "useId", "useTransition", "useDeferredValue",
  "useImperativeHandle", "useSyncExternalStore", "useDebugValue",
];

function ensureReactHooks(code: string): string {
  const needed = REACT_HOOKS.filter((h) => {
    // Called bare: `useState(`, not `React.useState(` and not part of a longer name.
    if (!new RegExp(`(?<![.\\w])${h}\\s*\\(`).test(code)) return false;
    // Skip if the component declares its own identifier with that name.
    if (new RegExp(`(?:function|const|let|var)\\s+${h}\\b`).test(code)) return false;
    return true;
  });
  if (needed.length === 0) return code;

  // Existing named react import: `import [React,] { ... } from 'react'`
  const namedRe = /import\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]react['"]/;
  const m = code.match(namedRe);
  if (m) {
    const current = new Set(m[1].split(",").map((s) => s.trim()).filter(Boolean));
    const before = current.size;
    needed.forEach((h) => current.add(h));
    if (current.size === before) return code;
    const merged = [...current].join(", ");
    return code.replace(namedRe, (full) => full.replace(/\{[^}]*\}/, `{ ${merged} }`));
  }

  // No named import (maybe just `import React from 'react'`, maybe nothing). A second
  // `from 'react'` specifier is valid ESM, so prepend a dedicated named import.
  return `import { ${needed.join(", ")} } from 'react';\n${code}`;
}

// Single deterministic pass applied to every model output before preview — repairs the
// common ReferenceErrors (missing icon / missing hook imports) in place, at zero cost,
// so we never burn a second 3-minute generation on something fixable locally.
function sanitizeCode(code: string): string {
  return ensureReactHooks(fixLucideImports(code));
}

// Builds the iframe srcdoc. Sucrase runs in the browser; React + lucide-react
// load from esm.sh via a native import map, so the generated component runs as a
// real ES module. `?external=react` forces lucide + react-dom to share the single
// React instance the import map provides — no hand-rolled module system, no dupes.
function buildPreviewDoc(code: string): string {
  // Defensive: drop any import the sandbox can't resolve. Only react / lucide-react
  // exist in the import map; a stray `import { Button } from '@shadcn/ui'` would
  // otherwise hard-fail module resolution and blank the whole preview.
  const allowed = /^(react($|\/)|lucide-react$)/;
  const cleaned = code
    .split("\n")
    .filter((line) => {
      const m = line.match(/^\s*import\b.*?from\s+['"]([^'"]+)['"]/);
      if (m) return allowed.test(m[1]);
      // side-effect imports: import 'whatever'
      const s = line.match(/^\s*import\s+['"]([^'"]+)['"]/);
      if (s) return allowed.test(s[1]);
      return true;
    })
    .join("\n");

  // Guarantee a default export so the dynamically-imported module exposes the component.
  const trimmed = cleaned.trim();
  const hasExport = /\bexport\s+(default|function|class|const|let|var)\b/.test(trimmed);

  let processedCode: string;
  if (!hasExport) {
    const hasDeclaration = /\b(function|class|const|let|var)\s+\w+/.test(trimmed);
    if (!hasDeclaration || trimmed.startsWith("<")) {
      processedCode = `const App = () => (\n${trimmed}\n);\nexport default App;`;
    } else {
      const m = trimmed.match(/(?:function|class|const|let|var)\s+(\w+)/);
      processedCode = `${trimmed}\nexport default ${m?.[1] ?? "App"};`;
    }
  } else {
    processedCode = code;
  }

  const escaped = JSON.stringify(processedCode);

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <script src="https://cdn.tailwindcss.com"></script>
  <script type="importmap">
  {
    "imports": {
      "react": "https://esm.sh/react@18",
      "react/": "https://esm.sh/react@18/",
      "react-dom": "https://esm.sh/react-dom@18?external=react",
      "react-dom/client": "https://esm.sh/react-dom@18/client?external=react",
      "lucide-react": "https://esm.sh/lucide-react?external=react"
    }
  }
  </script>
</head>
<body>
  <div id="root" class="p-4"></div>
  <script type="module">
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { transform as sucraseTransform } from 'https://esm.sh/sucrase@3';

    const root = document.getElementById('root');
    const showError = (msg) => {
      root.innerHTML =
        '<pre style="color:#ef4444;font-size:11px;padding:8px;white-space:pre-wrap;margin:0">' +
        msg + '</pre>';
    };
    window.addEventListener('error', (e) => showError(e.message));
    window.addEventListener('unhandledrejection', (e) =>
      showError(e.reason?.message ?? String(e.reason))
    );

    class ErrorBoundary extends React.Component {
      constructor(props) { super(props); this.state = { err: null }; }
      static getDerivedStateFromError(e) { return { err: e }; }
      render() {
        if (this.state.err)
          return React.createElement('pre', {
            style: { color:'#ef4444', fontSize:'11px', padding:'8px', whiteSpace:'pre-wrap', margin:0 }
          }, this.state.err.message);
        return this.props.children;
      }
    }

    try {
      // Strip TypeScript (the model often emits type annotations or type-only imports
      // like LucideIcon) and transform JSX. Sucrase elides imports whose bindings are
      // only used in type positions, so a stray import of LucideIcon disappears instead
      // of hard-failing module resolution. ES module imports for real values stay intact.
      // The automatic JSX runtime injects an import from 'react/jsx-runtime', which the
      // import map above resolves to esm.sh's React 18 build.
      const { code: js } = sucraseTransform(${escaped}, {
        transforms: ['typescript', 'jsx'],
        jsxRuntime: 'automatic',
        production: true,
      });

      const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
      const mod = await import(url);
      URL.revokeObjectURL(url);

      const exported =
        mod.default ?? Object.values(mod).find((v) => typeof v === 'function');

      if (exported == null) throw new Error('No se encontró un componente exportado');

      // The model sometimes exports a JSX element instead of a component function.
      const isElement = exported && typeof exported === 'object' && exported.$$typeof;
      const element = isElement
        ? exported
        : React.createElement(exported);

      createRoot(root).render(
        React.createElement(ErrorBoundary, null, element)
      );
    } catch (err) {
      showError(err.message);
    }
  </script>
</body>
</html>`;
}

const SESSION_KEY = "v0-interno-session";
const MODEL_KEY = "v0-interno-model";
const DEFAULT_MODEL = "deepseek-coder-v2:16b";

const TEMPLATES: { label: string; prompt: string }[] = [
  { label: "Tabla CRUD",  prompt: "Tabla de gestión de usuarios con columnas nombre, email, rol y estado (badge activo/inactivo), una barra de búsqueda arriba que filtre las filas, un botón de Agregar usuario y acciones de editar y eliminar por fila que funcionen modificando el estado. Incluí 6 usuarios de ejemplo realistas." },
  { label: "Formulario",  prompt: "Formulario de alta de contacto con campos de nombre, email, teléfono y un selector de categoría, cada uno con su label y placeholder, indicando los campos requeridos, más botones de enviar y cancelar. Al enviar, mostrá un mensaje de éxito." },
  { label: "Dashboard",   prompt: "Dashboard con 4 tarjetas de métricas, cada una con un ícono, el número grande, su label y la variación porcentual con flecha en verde o rojo según suba o baje; debajo, un listado de actividad reciente con avatar de iniciales, descripción y tiempo relativo. Datos de ejemplo realistas." },
  { label: "Login",       prompt: "Pantalla de login centrada en una tarjeta, con título, campos de email y contraseña, checkbox de recordarme, botón de ingresar a todo el ancho, link de recuperar contraseña y un separador con un botón de continuar con Google." },
  { label: "Modal",       prompt: "Un botón que al hacer clic abre un modal de confirmación de borrado, con overlay oscuro de fondo, título, descripción, botón de confirmar en rojo y botón de cancelar; ambos cierran el modal usando estado." },
  { label: "Kanban",      prompt: "Tablero kanban con 3 columnas (Por hacer, En progreso, Hecho), cada una con su contador de tarjetas en el encabezado y 2-3 tarjetas con título, badge de prioridad (alta/media/baja) en color y avatar de responsable con iniciales." },
];

type HistoryEntry = { type: "generate" | "iterate"; prompt: string };
type VersionSnapshot = { id: number; code: string; prompt: string; timestamp: Date };
type DiffLine = { type: "same" | "add" | "del"; text: string };

function computeDiff(oldCode: string, newCode: string): DiffLine[] {
  const a = oldCode.split("\n");
  const b = newCode.split("\n");
  const m = a.length, n = b.length;
  if (m * n > 250_000) return [];

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);

  const result: DiffLine[] = [];
  let i = m, j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
      result.unshift({ type: "same", text: a[i - 1] });
      i--; j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      result.unshift({ type: "add", text: b[j - 1] });
      j--;
    } else {
      result.unshift({ type: "del", text: a[i - 1] });
      i--;
    }
  }
  return result;
}

function buildExportFilename(history: HistoryEntry[]): string {
  const first = history.find((e) => e.type === "generate");
  if (!first) return "prototipo.html";
  const slug = first.prompt
    .trim()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/\s+/)
    .slice(0, 5)
    .join("-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-");
  return `prototipo-${slug}.html`;
}

function relativeTime(date: Date): string {
  const sec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (sec < 60) return "ahora";
  const min = Math.floor(sec / 60);
  if (min < 60) return `hace ${min} min`;
  const hr = Math.floor(min / 60);
  return `hace ${hr} h`;
}

export default function Home() {
  const [prompt, setPrompt] = useState("");
  const [rawCode, setRawCode] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [sessionActive, setSessionActive] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [iterPrompt, setIterPrompt] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [previewCode, setPreviewCode] = useState("");
  const [previewFull, setPreviewFull] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [versions, setVersions] = useState<VersionSnapshot[]>([]);
  const [activeVersionId, setActiveVersionId] = useState(-1);
  const versionIdRef = useRef(0);
  const [breakpoint, setBreakpoint] = useState<"mobile" | "tablet" | "desktop">("desktop");
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [diffLines, setDiffLines] = useState<DiffLine[] | null>(null);
  const diffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (diffTimerRef.current) clearTimeout(diffTimerRef.current); }, []);

  function closeDiff() {
    if (diffTimerRef.current) clearTimeout(diffTimerRef.current);
    setDiffLines(null);
  }

  // Fetch available Ollama models and restore saved model selection
  useEffect(() => {
    const saved = localStorage.getItem(MODEL_KEY) ?? DEFAULT_MODEL;
    fetch("http://localhost:11434/api/tags")
      .then((r) => r.json())
      .then((data) => {
        const names: string[] = (data?.models ?? []).map((m: { name: string }) => m.name);
        if (names.length > 0) {
          setAvailableModels(names);
          setModel(names.includes(saved) ? saved : names[0]);
        } else {
          setModel(saved);
        }
      })
      .catch(() => setModel(saved));
  }, []);

  // Persist selected model
  useEffect(() => {
    localStorage.setItem(MODEL_KEY, model);
  }, [model]);

  // Restore session from localStorage on mount
  useEffect(() => {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return;
      const s = JSON.parse(raw);
      if (typeof s?.code !== "string" || !s.code) return;
      setCode(s.code);
      setPreviewCode(s.previewCode ?? "");
      setHistory(s.history ?? []);
      setPrompt(s.prompt ?? "");
      const restoredVersions: VersionSnapshot[] = (s.versions ?? []).map(
        (v: { id: number; code: string; prompt: string; timestamp: string }) => ({
          ...v,
          timestamp: new Date(v.timestamp),
        })
      );
      if (restoredVersions.length > 0) {
        setVersions(restoredVersions);
        const maxId = Math.max(...restoredVersions.map((v) => v.id));
        setActiveVersionId(maxId);
        versionIdRef.current = maxId;
      }
      setSessionActive(true);
    } catch {
      // ignore corrupt or unexpected data
    }
  }, []);

  // Persist session to localStorage whenever relevant state changes
  useEffect(() => {
    if (!sessionActive) return;
    try {
      localStorage.setItem(
        SESSION_KEY,
        JSON.stringify({ code, previewCode, history, versions, prompt })
      );
    } catch {
      // ignore (e.g. storage quota exceeded)
    }
  }, [code, previewCode, history, versions, prompt, sessionActive]);

  function addVersion(newCode: string, promptText: string) {
    const id = ++versionIdRef.current;
    const snapshot: VersionSnapshot = { id, code: newCode, prompt: promptText, timestamp: new Date() };
    setVersions((v) => {
      const next = [...v, snapshot];
      return next.length > 20 ? next.slice(-20) : next;
    });
    setActiveVersionId(id);
  }

  function restoreVersion(v: VersionSnapshot) {
    setCode(v.code);
    setPreviewCode(v.code);
    setActiveVersionId(v.id);
  }

  async function streamRequest(
    body: object,
    onDone: (raw: string) => void
  ): Promise<void> {
    setError("");
    setThinking(true);
    setRawCode("");
    let firstChunk = true;
    let raw = "";

    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(
          (data as { error?: string }).error ??
            "No se pudo conectar con Ollama — ¿está corriendo en localhost:11434?"
        );
      }

      if (!res.body) throw new Error("Respuesta vacía del servidor");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (firstChunk) {
          setThinking(false);
          firstChunk = false;
        }
        raw += chunk;
        setRawCode(raw);
      }

      onDone(raw);
    } catch (e) {
      setThinking(false);
      setError(
        e instanceof Error
          ? e.message
          : "Error de conexión — ¿Ollama está corriendo?"
      );
    }
  }

  async function generate() {
    if (!prompt || loading) return;
    setCode("");
    setLoading(true);
    setSessionActive(true);
    setHistory([]);
    setIterPrompt("");
    setVersions([]);
    setActiveVersionId(-1);

    await streamRequest({ prompt, model }, (raw) => {
      const extracted = sanitizeCode(extractCode(raw));
      setCode(extracted);
      setPreviewCode(extracted);
      setHistory([{ type: "generate", prompt }]);
      addVersion(extracted, prompt);
    });

    setLoading(false);
  }

  async function iterate() {
    if (!iterPrompt || loading) return;
    const currentIterPrompt = iterPrompt;
    const prevCode = code;
    closeDiff();
    setIterPrompt("");
    setLoading(true);

    await streamRequest(
      { prompt: currentIterPrompt, currentCode: code, model },
      (raw) => {
        const full = extractCode(raw);
        if (full) {
          const fixed = sanitizeCode(full);
          setCode(fixed);
          setPreviewCode(fixed);
          setHistory((h) => [...h, { type: "iterate", prompt: currentIterPrompt }]);
          addVersion(fixed, currentIterPrompt);

          const diff = computeDiff(prevCode, fixed);
          const changed = diff.filter((l) => l.type !== "same").length;
          const total = Math.max(prevCode.split("\n").length, fixed.split("\n").length);
          if (changed > 0 && changed / total < 0.6) {
            setDiffLines(diff);
            diffTimerRef.current = setTimeout(() => setDiffLines(null), 4000);
          }
        } else {
          setError("El modelo no devolvió un componente válido. Probá reformular la instrucción.");
        }
      }
    );

    setLoading(false);
  }

  function reset() {
    setSessionActive(false);
    setCode("");
    setRawCode("");
    setPreviewCode("");
    setHistory([]);
    setIterPrompt("");
    setPrompt("");
    setError("");
    setThinking(false);
    setLoading(false);
    setPreviewFull(false);
    setVersions([]);
    setActiveVersionId(-1);
    setBreakpoint("desktop");
    closeDiff();
    localStorage.removeItem(SESSION_KEY);
  }

  function exportHtml() {
    const html = buildPreviewDoc(previewCode);
    const blob = new Blob([html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = buildExportFilename(history);
    a.click();
    URL.revokeObjectURL(url);
  }

  async function copyCode() {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const displayCode = loading ? rawCode : code;

  return (
    <div className="min-h-screen bg-muted/30">
      {/* Top bar */}
      <header className="border-b bg-card">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center gap-3">
          <Image
            src="/ud-logo.png"
            alt="UD-TI para Industria"
            width={2000}
            height={1008}
            priority
            className="h-9 w-auto"
          />
          <span className="h-6 w-px bg-border" />
          <div className="leading-tight">
            <span className="block text-sm font-semibold tracking-tight">Studio</span>
            <span className="hidden text-xs text-muted-foreground sm:block">
              Generador de componentes y prototipos
            </span>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-6 py-8 flex flex-col gap-8">

        {!sessionActive ? (
          /* ── Initial prompt ── */
          <div className="bg-card border rounded-xl shadow-sm p-4 flex flex-col gap-3">
            <Textarea
              className="resize-none min-h-24 border-0 shadow-none focus-visible:ring-0 px-0 py-0 text-sm"
              placeholder="Describí el componente que querés… ej: un botón verde que diga Bienvenido"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !loading && prompt)
                  generate();
              }}
            />
            <div className="flex gap-1.5 overflow-x-auto pb-0.5 -mx-1 px-1">
              {TEMPLATES.map((t) => (
                <Button
                  key={t.label}
                  variant="outline"
                  size="sm"
                  onClick={() => setPrompt(t.prompt)}
                  className="shrink-0 whitespace-nowrap text-muted-foreground"
                >
                  {t.label}
                </Button>
              ))}
            </div>
            <div className="flex items-center justify-between border-t pt-3">
              <Select value={model} onValueChange={(v) => v && setModel(v)}>
                <SelectTrigger className="h-8 text-xs max-w-[180px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(availableModels.length > 0 ? availableModels : [DEFAULT_MODEL]).map((m) => (
                    <SelectItem key={m} value={m} className="text-xs">{m}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button onClick={generate} disabled={loading || !prompt} size="sm">
                Generar
                <ArrowRight />
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* ── Code + Preview ── */}
            <div className={previewFull ? "flex flex-col gap-2" : "grid grid-cols-[2fr_3fr] gap-4"}>
              {/* Code panel — hidden when preview is expanded */}
              {!previewFull && (
                <div className="flex flex-col gap-2 min-w-0">
                  <div className="flex items-center justify-between h-5">
                    <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {diffLines ? "Diff" : "Código"}
                    </span>
                    <div className="flex items-center gap-1">
                      {diffLines && (
                        <Button variant="ghost" size="icon-xs" onClick={closeDiff} title="Cerrar diff">
                          <X />
                        </Button>
                      )}
                      {!loading && code && !diffLines && (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={copyCode}
                          title={copied ? "¡Copiado!" : "Copiar código"}
                        >
                          {copied ? <Check className="text-green-500" /> : <Copy />}
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="bg-zinc-950 rounded-xl flex flex-col h-[560px] overflow-hidden">
                    {diffLines ? (
                      <div
                        className="flex-1 overflow-y-auto min-h-0 cursor-pointer select-none"
                        onClick={closeDiff}
                        title="Click para cerrar el diff"
                      >
                        {diffLines.map((line, idx) => (
                          <div
                            key={idx}
                            className={`flex items-start px-2 font-mono text-xs leading-relaxed ${
                              line.type === "add"
                                ? "bg-green-950/40 text-green-300"
                                : line.type === "del"
                                ? "bg-red-950/40 text-red-300"
                                : "text-zinc-600"
                            }`}
                          >
                            <span className="w-4 shrink-0 text-right mr-3 select-none opacity-60">
                              {line.type === "add" ? "+" : line.type === "del" ? "−" : " "}
                            </span>
                            <span className="whitespace-pre">{line.text || " "}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <textarea
                        className="text-zinc-100 p-4 text-xs leading-relaxed font-mono resize-none w-full flex-1 bg-transparent outline-none placeholder:text-zinc-600 min-h-0"
                        value={thinking ? "" : displayCode}
                        readOnly={loading}
                        placeholder={thinking ? "Pensando…" : "El código aparecerá aquí"}
                        onChange={(e) => setCode(e.target.value)}
                        onBlur={() => { if (!loading && code) setPreviewCode(code); }}
                        spellCheck={false}
                        autoCorrect="off"
                        autoCapitalize="off"
                      />
                    )}
                    {versions.length > 0 && (
                      <div className="border-t border-zinc-800 flex-shrink-0">
                        <div className="px-3 py-1 text-[10px] uppercase tracking-wide text-zinc-600">
                          Versiones
                        </div>
                        <div className="overflow-y-auto max-h-[130px]">
                          {[...versions].reverse().map((v, ri) => (
                            <button
                              key={v.id}
                              type="button"
                              onClick={() => restoreVersion(v)}
                              className={`flex items-center gap-2 w-full text-left px-3 py-1.5 text-xs transition-colors ${
                                v.id === activeVersionId
                                  ? "bg-zinc-700 text-zinc-100"
                                  : "text-zinc-400 hover:bg-zinc-800/60"
                              }`}
                            >
                              <span className="shrink-0 text-[10px] font-mono text-zinc-500 w-5">
                                v{versions.length - ri}
                              </span>
                              <span className="truncate flex-1">{v.prompt}</span>
                              <span className={`shrink-0 text-[10px] ${v.id === activeVersionId ? "text-zinc-400" : "text-zinc-600"}`}>
                                {relativeTime(v.timestamp)}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Preview panel */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between h-5">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Preview
                  </span>
                  {previewCode && (
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => setBreakpoint("mobile")}
                        title="Mobile (375px)"
                        className={breakpoint === "mobile" ? "bg-muted text-foreground" : ""}
                      >
                        <Smartphone />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => setBreakpoint("tablet")}
                        title="Tablet (768px)"
                        className={breakpoint === "tablet" ? "bg-muted text-foreground" : ""}
                      >
                        <Tablet />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => setBreakpoint("desktop")}
                        title="Desktop (ancho completo)"
                        className={breakpoint === "desktop" ? "bg-muted text-foreground" : ""}
                      >
                        <Monitor />
                      </Button>
                      <div className="w-px h-3.5 bg-border mx-0.5" />
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => setPreviewNonce((n) => n + 1)}
                        title="Recargar preview"
                      >
                        <RefreshCw />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={exportHtml}
                        title="Exportar HTML"
                      >
                        <Download />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => setPreviewFull((v) => !v)}
                        title={previewFull ? "Vista dividida" : "Expandir preview"}
                      >
                        {previewFull ? <Minimize2 /> : <Maximize2 />}
                      </Button>
                    </div>
                  )}
                </div>
                {previewCode ? (
                  <div
                    className={`border rounded-xl w-full overflow-hidden ${previewFull ? "h-[calc(100vh-260px)]" : "h-[560px]"} ${breakpoint !== "desktop" ? "bg-muted flex justify-center" : ""}`}
                  >
                    <iframe
                      key={previewCode + previewNonce}
                      srcDoc={buildPreviewDoc(previewCode)}
                      sandbox="allow-scripts allow-same-origin"
                      title="Preview"
                      className={`bg-white h-full flex-shrink-0 ${breakpoint === "mobile" ? "w-[375px]" : breakpoint === "tablet" ? "w-[768px]" : "w-full"}`}
                    />
                  </div>
                ) : (
                  <div className={`bg-card border rounded-xl w-full flex items-center justify-center gap-2 text-muted-foreground ${previewFull ? "h-[calc(100vh-260px)]" : "h-[560px]"}`}>
                    {loading && <Loader2 className="size-4 animate-spin" />}
                    <span className="text-sm">
                      {thinking ? "Pensando…" : "Esperando código…"}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* ── Error banner ── */}
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {/* ── History + iteration input ── */}
            <div className="flex flex-col gap-3">
              {history.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  {history.map((entry, i) => (
                    <div key={i} className="flex items-start gap-2 text-sm">
                      <Badge
                        variant={entry.type === "generate" ? "default" : "secondary"}
                        className="mt-0.5 shrink-0"
                      >
                        {entry.type === "generate" ? "inicio" : "cambio"}
                      </Badge>
                      <span className="text-muted-foreground pt-0.5">{entry.prompt}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="bg-card border rounded-xl shadow-sm p-4 flex flex-col gap-3">
                <Textarea
                  className="resize-none min-h-0 border-0 shadow-none focus-visible:ring-0 px-0 py-0 text-sm disabled:opacity-50"
                  placeholder="Instrucción de cambio… ej: hacé el botón azul, agregá un ícono"
                  value={iterPrompt}
                  disabled={loading}
                  onChange={(e) => setIterPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      (e.metaKey || e.ctrlKey) &&
                      !loading &&
                      iterPrompt
                    )
                      iterate();
                  }}
                />
                <div className="flex items-center justify-between border-t pt-3">
                  <div className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={reset}
                      disabled={loading}
                      className="text-muted-foreground gap-1.5"
                    >
                      <RotateCcw />
                      Empezar de cero
                    </Button>
                    <Select value={model} onValueChange={(v) => v && setModel(v)}>
                      <SelectTrigger className="h-8 text-xs max-w-[180px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(availableModels.length > 0 ? availableModels : [DEFAULT_MODEL]).map((m) => (
                          <SelectItem key={m} value={m} className="text-xs">{m}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button
                    onClick={iterate}
                    disabled={loading || !iterPrompt}
                    size="sm"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="animate-spin" />
                        {thinking ? "Pensando…" : "Aplicando…"}
                      </>
                    ) : (
                      <>
                        Aplicar cambio
                        <ArrowRight />
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
