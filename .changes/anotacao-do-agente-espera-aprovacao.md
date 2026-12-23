---
impacto: capacidade_nova
secao: alterado
titulo: A anotação do agente na memória da empresa espera a sua aprovação
---

Quando um agente usa a ferramenta "Anotar uma regra aprendida", a anotação fica
pendente até um gerente ou administrador aprovar. Só depois disso os agentes a
seguem. Se a sua empresa usa essa ferramenta, conte com esse passo no dia a dia.

As pendentes aparecem em IA › Memória, no quadro "Aguardando aprovação", com os
botões Aprovar e Descartar, e a Central mostra um aviso enquanto houver alguma
esperando. O painel de evolução conta a anotação depois de aprovada.

As anotações já ativas continuam valendo. Elas ficam na mesma tela, com o selo
"anotado pelo agente", e o botão Arquivar tira uma delas do atendimento.

Se você tem uma integração: `GET /api/v1/ai/memory` pode trazer `status: "proposed"`
em `entries`, e a ferramenta `crm_save_org_memory` responde com `status: "proposed"`
e com o campo `pendente_de_aprovacao`.
