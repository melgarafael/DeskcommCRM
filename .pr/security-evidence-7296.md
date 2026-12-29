# Evidência de segurança do PR #7296

Medição local em Linux com Node.js 24.22.3 e Vitest 4.1.11, no commit
`0d5db54ada06f26ad43343a61698205d746a959e`. O resultado abaixo registra o código e os testes exercitados.

## Limite verificado

O teste chama o handler de `crm_start_conversation_and_send` e o resolvedor
`openSharedContactConversation` reais. Usa dublês para banco, controle de ritmo
e envio. Sete cenários recusam a abertura e o envio quando falta uma mensagem
recebida válida. Isso inclui histórico só de saída, mensagem de outra conversa
ou empresa, outra sessão, outro contato e conversa em grupo. Cada recusa verifica
zero chamadas RPC de abertura e zero chamadas de envio. O controle positivo já
tem entrada na conversa individual do canal escolhido e chama o envio uma vez.

## Comando e resultado

```sh
pnpm exec vitest run --project produto --maxWorkers=2 --testTimeout=120000 --reporter=verbose \
  lib/messaging/open-shared-contact-conversation.test.ts \
  lib/mcp/tools/start-conversation.test.ts \
  tests/unit/contato-pessoal-mcp.test.ts
```

```text
Test Files  3 passed (3)
Tests  66 passed (66)
Exit code  0
```

O arquivo de teste entra na suíte `produto` do CI. Os passos de testes unitários
em [.github/workflows/ci.yml](../.github/workflows/ci.yml) executam essa suíte em
partes e repassam falhas ao job `verify`.

Não houve teste com WhatsApp real, RLS em banco real ou autenticação via
requisição ao servidor MCP. A medição é local. O resultado do ECC Tools
depende da execução do app no GitHub.
