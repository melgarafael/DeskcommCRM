---
impacto: capacidade_nova
secao: adicionado
titulo: IP e navegador do clique da Meta gravados no clique e enviados em par nas conversões
---

As rotas públicas de captura da Meta (`/api/v1/anuncios/meta/[org]` e links rastreáveis em `/api/v1/rastreio/[id]` no ramo da Meta, sem alterar cliques do Google) agora gravam o endereço IP validado (`client_ip_address`, preservando IPv4, IPv6 e IPv4 mapeado) e o navegador validado em ASCII imprimível de 1 a 512 caracteres sem truncar (`client_user_agent`) diretamente em `meta_ads_click_refs`, sem copiar esses campos para `contacts.source_metadata`. No envio de conversões à Meta, `fbc` e `fbp` seguem vindo do primeiro toque na ficha do contato, enquanto IP e navegador vêm em par do clique casado mais recente com identidade (apenas no ramo Meta de página/ref, excluindo origem deduzida pelo horário, CTWA e Google; o campo que faltar no clique não é completado pela ficha, e sem nenhum clique com identidade permanece o fallback de `source_metadata`). Contatos restringidos continuam sem IP nem navegador, e erros de leitura ou gravação nunca registram o IP em log. Um clique com mais de 90 dias já não leva IP nem navegador: o cron diário `data-retention` executa `fn_expurgar_identidade_do_clique_vencida` em lotes para redigir IP, navegador e `fbc` e `fbp` do clique, e a anonimização do contato limpa os mesmos campos imediatamente por gatilho no banco (a cópia na ficha sai pela anonimização, e o `fbclid` fica). Em instalações atrás da Cloudflare, o endereço real do cliente segue a variável `IP_DO_CLIENTE_HEADER` (`cf-connecting-ip`).

Contribuição de @felipebarbosavasconcelos13-coder (#5391).
