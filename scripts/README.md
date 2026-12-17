# scripts/

CLI utilities pra operação local e de produção.

## Lista

- `seed-tenant.ts` — Cria um tenant manualmente (modo BPO). Placeholder; implementação na Spec 01.
- `defasagem-dos-readmes.ts` — **relatório, não gate**: lista o que está no `README.md` e não está no `README.en.md` (e vice-versa) — seções por nível e blocos de código por seção. Sai **0 sempre**; `--falhar` transforma em gate, e é decisão de quem paga o custo da tradução. Use `pnpm defasagem:readmes` (aceita `-- --traducao README.es.md`). A decisão de NÃO selar os READMEs está em `selar-traducao.selo.ts`, e é este script que ocupa o lugar do selo.

## Convenções

- Todos em TypeScript (executar via `npx tsx scripts/<nome>.ts`)
- Sempre validar input com Zod
- Logar via `console.error` (stderr) pra mensagens operacionais; `console.log` (stdout) só pra output estruturado consumível por pipe
- Operações destrutivas exigem flag `--confirm` ou prompt interativo
- Toda mutação relevante gera entrada em `api_audit_log` com `actor=script:<nome>`
