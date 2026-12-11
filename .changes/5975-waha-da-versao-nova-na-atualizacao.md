---
impacto: nada_mudou
secao: corrigido
titulo: A atualização sobe o WAHA no padrão da versão nova quando o `.env` não escolhe um
---

Com `WAHA_IMAGE` fora do `.env`, a atualização baixava e recriava o WAHA no padrão da versão **de origem** (por exemplo `devlikeapro/waha:latest-2026.7.2` numa atualização da v1.124.0 para a v1.143.0), e não no padrão da versão nova. O motivo: o `update.sh` exportava o padrão do kit antigo antes de trocar o código, e o Compose prefere a variável do ambiente à do `.env`. Agora, depois da troca, esse padrão exportado dá lugar ao da versão nova, no download antecipado e no `up -d`. O `.env` não é alterado, e uma imagem escolhida pelo operador (no `.env` ou exportada à mão, como o WAHA Plus) continua valendo. Volumes de sessão e mídia são os mesmos de antes.

Relatado na comunidade em #5975. Crédito: @liderit.
