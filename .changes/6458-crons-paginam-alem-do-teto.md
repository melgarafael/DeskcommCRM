---
impacto: nada_mudou
secao: corrigido
titulo: Os crons de propostas, aniversários e resumo da agenda leem além do teto de linhas
---

Três varreduras de cron paravam no teto de linhas da resposta sem avisar e o excedente ficava de fora:

- **Vencimento de propostas**: a leitura das propostas `enviada` agora pagina em ordem estável (`id`); uma proposta vencida além da milésima vira `vencida` e abre o aviso na Central.
- **Aniversários**: as organizações com regra `contact.birthday` são lidas em lotes (a 101ª em diante deixa de ficar de fora) e os contatos aniversariantes de cada uma são lidos por páginas em ordem estável, sem o corte fixo de 200.
- **Resumo do dia**: a leitura das organizações com o aviso ligado pagina em ordem estável por `organization_id`, então todas recebem o resumo das 7h e o lembrete ao dono, em vez de só as 200 primeiras.

Nenhuma regra de negócio mudou; o que mudou é que a leitura completa deixa de depender da ordem física da tabela.
