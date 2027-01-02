---
impacto: capacidade_nova
secao: adicionado
titulo: Trocar o domínio do CRM sem derrubar o endereço anterior
---
Em VPS com Traefik, o domínio antigo em `DOMAIN_ANTERIOR` continua recebendo os webhooks já cadastrados nos provedores e leva as páginas ao domínio novo, no mesmo caminho. O passo a passo está em `docs/runbooks/deploy.md`. Sem a variável, nada muda. Crédito: @jmpo.
