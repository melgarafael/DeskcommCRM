---
impacto: capacidade_nova
secao: adicionado
titulo: Scraper, a busca de empresas por nicho e região que vai para o funil
---

Novo módulo opcional, desligado por padrão: quem administra o servidor liga o **Scraper** em `/admin/sistema`. A tela busca empresas no Google Maps por nicho e região (ou por um ponto no mapa, com raio), mostra telefone, site, redes, e-mail e nota de cada uma, filtra quem tem WhatsApp, quem não tem site e quem tem e-mail, e leva as escolhidas para um funil com a etiqueta do nicho. Nenhuma mensagem sai sozinha. A busca é executada pela ponte `scripts/scraper-ponte.ts`, que roda fora do app: com `SERPER_API_KEY` ela usa a Serper; sem a chave, fala com um programa de busca local em `SCRAPER_URL`.
