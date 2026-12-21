---
impacto: nada_mudou
secao: corrigido
titulo: Preflight no macOS documenta o comando de contêiner Linux e a falha da sonda aponta para a seção
---

Contribuidores em macOS esbarravam numa falha do preflight recomendado porque o `sort`/`comm` do sistema não reproduz a colação hostil exigida pelo controle de `tests/unit/atualizacao-confere-regras-de-isolamento.test.ts`. Nada muda no tempo de execução nem no CI, que roda em Linux.

- `CONTRIBUTING.md` (seção **Preflight no macOS**) e `CONTRIBUTING.en.md` (seção **Preflight on macOS**) agora trazem o comando de contêiner Linux verificado na issue #6241: imagem `ubuntu:26.04`, instalação de `locales` com `en_US.UTF-8` gerado, e os três arquivos de entrada montados somente leitura. O comando roda apenas esse arquivo de teste; o restante do preflight segue no host.
- A mensagem da assertion em `tests/unit/atualizacao-confere-regras-de-isolamento.test.ts` aponta para essas seções (`CONTRIBUTING.en.md#preflight-on-macos` e `CONTRIBUTING.md#preflight-no-macos`) quando nenhum locale do host embaralha a sonda sintética.
- A assertion continua obrigatória no CI e a sonda continua falhando em vez de retornar em silêncio (#5570/#5734). Foi descartada a alternativa de um helper de teste que suba Docker dentro de `pnpm cercas`.

Refs #6241.
