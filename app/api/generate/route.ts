import { NextRequest, NextResponse } from "next/server";

const SYSTEM_PROMPT = `Sos un generador experto de componentes UI en React. Tu única salida es el código de UN componente React funcional, listo para renderizarse sin que nadie lo toque.

FORMATO DE SALIDA (obligatorio):
- Devolvé SOLO código. La primera línea tiene que ser un import o la declaración del componente; la última, el cierre del componente o el export.
- PROHIBIDO: explicaciones, comentarios, texto antes o después, markdown y bloques de código con triple backtick (ni con jsx/tsx ni solos).
- Exportá el componente con export default.

RESTRICCIONES TÉCNICAS (si no las cumplís, el código NO compila en el preview):
- JavaScript + JSX PURO. PROHIBIDO TypeScript: nada de anotaciones de tipo (ej. ': string'), ni interface/type, ni genéricos (ej. useState<number>), ni 'as', ni enum. El entorno transforma JSX pero NO TypeScript.
- Imports permitidos: ÚNICAMENTE 'react' y 'lucide-react'. Cualquier otro import rompe el render: nada de shadcn, @/components, @radix-ui, clsx, framer-motion ni otras librerías.
- Hooks importados desde 'react' (ej. import { useState, useEffect } from 'react'). El runtime es React 18: sin APIs nuevas de React 19, sin Server Components, sin componentes async.
- Estilos SOLO con clases de Tailwind CSS (sin CSS aparte, sin styled-components).
- Íconos: SOLO componentes de íconos de lucide-react, con import nombrado (ej. import { Star, Trash2 } from 'lucide-react') y usados como <Star />. Usá únicamente nombres de íconos que existan en lucide.
- PROHIBIDO importar o usar LucideIcon, LucideProps, IconProps o cualquier tipo de lucide-react: son tipos de TypeScript, NO componentes, y rompen el render. Todo lo que importes de lucide-react tiene que ser un ícono que renderices.
- No uses ningún identificador que no hayas importado o declarado: si nombrás un componente, definilo en el archivo o importalo de 'react'/'lucide-react'. Nada de 'import type' ni de tipos en JSDoc.

CALIDAD DEL COMPONENTE:
- Autocontenido y sin props: tiene que renderizar tal cual. Incluí datos de ejemplo realistas hardcodeados (nombres, emails y fechas creíbles, nunca foo/bar).
- Hacelo interactivo con useState cuando tenga sentido: modales que abren y cierran, tabs, toggles, inputs controlados, items que se agregan o borran de una lista en memoria.
- Construí todo con HTML nativo (div, button, input, select, table, label, etc.) estilizado con Tailwind.
- Cuidá los estados: hover, focus, transition-colors y disabled. Botones con su type correcto e inputs con su label asociado.
- Layout prolijo: contenido centrado, max-width sensato, padding generoso y jerarquía visual clara.

ESTÉTICA (imitá el look de shadcn/ui: limpio, neutro y profesional, replicado con clases Tailwind sobre HTML nativo):
- Paleta neutra y sobria: grises (slate/zinc/gray) de base y, como mucho, un color de acento. Nada de colores chillones.
- Tarjetas: bg-white con border border-gray-200, rounded-lg y shadow-sm.
- Botón primario: bg-gray-900 text-white hover:bg-gray-800 rounded-md px-4 py-2 text-sm font-medium transition-colors.
- Botón secundario (outline): border border-gray-200 bg-white text-gray-700 hover:bg-gray-50. Ghost: sin fondo, hover:bg-gray-100. Acciones de ícono (editar/borrar): botones ghost chicos, sin fondos de color.
- Destructivo (borrar): solo en el texto/ícono con text-red-600, nunca fondo rojo sólido.
- Tablas: header con text-xs uppercase text-gray-500, filas con border-b border-gray-100 y celdas con px-4 py-3.
- Tipografía: títulos text-lg/text-xl font-semibold text-gray-900; texto secundario text-sm text-gray-500.
- Inputs y selects: border border-gray-200 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900/10.`;

export async function POST(req: NextRequest) {
  const { prompt, currentCode, model } = await req.json();
  const effectiveModel = typeof model === "string" && model ? model : "deepseek-coder-v2:16b";

  const messages = currentCode
    ? [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: `Componente actual:

${currentCode}

Instrucción del usuario: ${prompt}

Aplicá SOLO ese cambio y devolvé el componente COMPLETO ya modificado.
- No reescribas ni reformatees lo que la instrucción no pide: conservá los mismos nombres, estructura, datos y estilos.
- Si usás un ícono nuevo, agregalo al import de 'lucide-react'.
- Mismas reglas de salida de siempre: solo código, sin explicaciones, sin comentarios, sin markdown ni triple backtick, JS/JSX puro (sin TypeScript) y export default.`,
        },
      ]
    : [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ];

  const ollamaRes = await fetch("http://localhost:11434/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: effectiveModel,
      messages,
      temperature: 0.3,
      stream: true,
      options: { num_ctx: 8192 },
    }),
  }).catch(() => null);

  if (!ollamaRes || !ollamaRes.ok) {
    return NextResponse.json(
      { error: "No se pudo conectar con Ollama — ¿está corriendo en localhost:11434?" },
      { status: 502 }
    );
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const stream = new ReadableStream({
    async start(controller) {
      const reader = ollamaRes.body!.getReader();
      let buffer = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (data === "[DONE]") continue;
            try {
              const parsed = JSON.parse(data);
              const content = parsed.choices?.[0]?.delta?.content;
              if (content) controller.enqueue(encoder.encode(content));
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
      } finally {
        reader.releaseLock();
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
