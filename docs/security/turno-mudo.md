# Autoridade do turno durante a correção

Uma resposta tardia do modelo só pode abrir um caso ou emitir um aviso enquanto o turno original ainda controla o atendimento. Ao assumir a conversa, a pessoa revoga essa autorização. Devolver a conversa à IA permite um turno novo. O trabalho que já perdeu a autorização continua inválido.

## Como verificar

Em um checkout de testes com Docker, execute o teste do handler contra um PostgreSQL descartável. A suíte chama a mesma função de atribuição da Inbox, verifica o responsável após assumir e devolver, espera a recusa do turno antigo e confere envios, casos, avisos e transições de etapa. Os cenários incluem agentes com e sem casos humanos habilitados.

```sh
pnpm test:db tests/invariants/turno-mudo-pede-uma-correcao.test.ts
```

Para procurar segredos no diff final, use Gitleaks 8 na raiz do checkout, com `BASE` apontando para o commit de base do PR. O código de saída e o SARIF permitem conferir essa varredura separadamente do teste de autoridade.

```bash
set -euo pipefail
git diff --no-ext-diff "$BASE" HEAD | gitleaks stdin --redact --report-format sarif --report-path /tmp/turno-mudo.sarif
```
