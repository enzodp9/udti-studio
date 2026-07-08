# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Commands

```bash
npm run dev      # Start development server
npm run build    # Production build
npm run start    # Start production server
npm run lint     # Run ESLint
```

No test runner is configured yet.

## Stack

- **Next.js 16.2.7** with App Router — breaking changes from earlier versions; read `node_modules/next/dist/docs/` before writing code
- **React 19.2.4** — new APIs (use, Actions, `useOptimistic`, etc.) may differ from training data
- **Tailwind CSS v4** via `@tailwindcss/postcss` — configuration is CSS-first, no `tailwind.config.js`; utility names and behaviour changed from v3
- **TypeScript** in strict mode

## Architecture

App Router layout under `app/`. All components are React Server Components by default; add `"use client"` only when browser APIs or client state are needed.

Path alias `@/*` maps to the project root (e.g. `@/app/...`, `@/components/...`).

Global styles live in [app/globals.css](app/globals.css) using `@import "tailwindcss"` (Tailwind v4 syntax).

Fonts are loaded via `next/font` in [app/layout.tsx](app/layout.tsx).
