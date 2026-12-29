# Autorização por contato — evidência da correção da #7082

O filtro só reconhece o endereço de início que a instalação geraria para um
código no formato esperado. O reconhecimento do endereço não concede acesso.
A rota continua responsável por conferir o pedido, o prazo e o uso único.

## Reprodução

No commit `35404a584`, com Node 22 e dados fictícios, rodei os quatro arquivos juntos.

```sh
pnpm test:unit tests/unit/link-de-inicio-mcp.security.test.ts \
  tests/unit/gate-vazamento-interno.test.ts tests/unit/vazamento-interno-detector.test.ts \
  lib/mcp/servidor-externo/do-agente/oauth-por-contato.test.ts
```

- 4 arquivos, 309 testes aprovados. Os controles cobrem outra origem, porta,
  prefixo, caminho alterado, código inválido e termos internos ao redor do link.
- O detector e a cadeia de envio receberam o mesmo texto. O transporte simulado
  recebeu cada mensagem legítima uma vez, sem alteração.
- No commit inicial `70f73d03c`, ao remover apenas a chamada a
  `semLinkDeAutorizacao`, 4 dos 27 testes do arquivo do gate falharam.
  Restaurada a linha, os 27 passaram.

## Varredura de segredos

```sh
gitleaks git --log-opts="baf820f9f8f03ef0eca41f0a70b09bce5e5db265..35404a5843e94e77bda822a5b38abdffba60113e" \
  --redact --no-banner --report-format sarif --report-path /tmp/7082.sarif .
jq 'del(.runs[].tool.driver.rules)' /tmp/7082.sarif > results.sarif
```

O Gitleaks 8.30.1 examinou dois commits e saiu com código 0, sem achados.
O [SARIF](results.sarif) conserva todos os resultados e omite apenas o catálogo
de regras. A varredura cobre o diff indicado. A entrega pelo WhatsApp e a
autorização com provedor real ficam fora desta medição.
