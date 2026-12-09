---
impacto: capacidade_nova
secao: adicionado
titulo: Conversões da Meta passam a levar o IP e o navegador do clique no anúncio
---

O CRM passa a guardar o IP e o navegador do clique no anúncio da Meta e a enviá-los à Meta somente quando a etapa escolhe esses identificadores, para melhorar o pareamento das conversões. Contatos restringidos continuam sem levar esses dados, e os cliques do Google não mudam.

Esses dados saem sozinhos aos 90 dias, e também quando o contato é anonimizado ou excluído. Enquanto estiverem guardados, entram na cópia de dados que o titular pede.

Em instalações atrás da Cloudflare, vale `IP_DO_CLIENTE_HEADER` (como `cf-connecting-ip`) para registrar o endereço real do cliente. Nenhuma ação é necessária nas demais instalações.

Contribuição de @felipebarbosavasconcelos13-coder (#5391).
