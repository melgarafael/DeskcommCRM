# Telas do Admin no mesmo padrão: antes e depois

Os dois lados rodaram ao mesmo tempo, na mesma máquina, **contra o mesmo banco**:

- **Antes:** imagem publicada `ghcr.io/melgarafael/deskcommcrm:stable` (1.180.0).
- **Depois:** imagem construída desta branch pelo `Dockerfile` do repositório.

O schema veio de uma instalação existente, já atualizada para a versão da branch, e
não de um `baseline.sql` recém-aplicado. Os dados foram apagados e trocados por três
empresas fictícias, criadas depois do `scripts/bootstrap-owner.ts`.

| arquivo | o que mostra |
|---|---|
| `1-recursos-opcionais.png` | `/admin/sistema`: uma página de 9.056 px vira quatro abas; a de Servidor tem 1.879 px. A videochamada se ajusta pela tela e a telefonia por SIP mostra a situação real. |
| `2-configuracao-e-email.png` | O valor salvo sai da linha "Agora:" e entra no campo. O serviço externo de e-mail ganha o passo a passo. |
| `3-dashboard-lgpd-incidentes.png` | Uso e custo vira aba do Dashboard. Filtros do mesmo tamanho e lista vazia com a mesma peça. |
| `4-inbox.png` | A mesma conversa: antes abria na primeira mensagem, agora abre na última. O "depois" tem duas mensagens a mais, recebidas durante a medição. |
| `5-celular.png` | Recursos e Inbox em 390 px. |

## Inbox: requisições da lista com mensagens chegando

Vinte mensagens gravadas no banco, uma a cada 400 ms, com `/admin/inbox` aberto:

| | requisições da lista | linhas novas em `api_audit_log` |
|---|---|---|
| antes | 20 | 20 |
| depois | 3 | 3 |
