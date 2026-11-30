---
impacto: nada_mudou
secao: corrigido
titulo: Agenda › remarcar, concluir ou cancelar um compromisso ligado a um negócio não deixa mais erro de chave duplicada no log do banco
---

Cada mudança de situação de um compromisso ligado a um negócio tentava gravar de novo o vínculo entre o compromisso e o negócio, que já existia. O app seguia funcionando, mas o log do Postgres registrava `duplicate key value violates unique constraint "uniq_crm_lead_links_lead_target_link"` a cada remarcação, conclusão, falta ou cancelamento. Agora o vínculo é gravado uma vez só. Se gravá-lo falhar de verdade, a falha aparece no log da aplicação em vez de sumir.

Contribuição de @Yshuro, a partir da issue #5373 aberta por @hayslam.
