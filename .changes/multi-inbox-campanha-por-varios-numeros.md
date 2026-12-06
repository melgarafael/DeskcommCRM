---
impacto: capacidade_nova
secao: adicionado
titulo: Multi-inbox, a campanha de prospecção repartida entre vários números
---
Módulo opcional **Multi-inbox** (desligado por padrão; liga em `/admin/sistema`): uma campanha de prospecção repartida entre vários números de WhatsApp. Você escolhe os nichos (etiquetas), escreve a mensagem e dá a cada número uma meta de leads por dia; o motor enche um número até a meta e passa ao próximo, sorteia o intervalo entre envios dentro da faixa escolhida, respeita o aquecimento do número novo, confere se o telefone tem WhatsApp antes de mandar, mostra "digitando…" antes da primeira mensagem, varia a saudação de abertura a cada lead e tira do rodízio o número que começa a falhar a entrega. Só entram leads que nunca conversaram no CRM e que não estão em outra campanha viva. Migration 9658: quatro colunas novas em `campaigns`, nulas nas campanhas que já existem.
