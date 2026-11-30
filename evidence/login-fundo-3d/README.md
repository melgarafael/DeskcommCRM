# Fundo 3D das telas de acesso — evidência

Capturas no Chromium headless (Playwright 1.49) de uma prévia ISOLADA: o
componente `components/auth/FundoRastreadores3D.tsx` empacotado com esbuild e
montado atrás de um cartão que imita o layout de `app/(public)/layout.tsx`.
NÃO é o app com banco fresco — a prova pela tela no ambiente estilo VPS
(docs/doctrine/qa-visual.md) ainda falta.

| Arquivo | Cenário |
|---|---|
| `escuro-1440.png` | tema escuro, 1440×900, 2,5 s de animação |
| `claro-1440.png` | tema claro, 1440×900, mouse movido (paralaxe) |
| `celular-movimento-reduzido.png` | 390×844, `prefers-reduced-motion: reduce` (quadro parado) |

Console sem erros nos três. FPS medido sem GPU (software): 17–35.
