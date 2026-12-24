---
impacto: capacidade_nova
secao: alterado
titulo: A anotação do agente na memória da empresa espera a sua aprovação
---

Quando um agente usa a ferramenta "Anotar uma regra aprendida", a anotação fica
pendente até um gerente ou administrador aprovar. Só depois disso os agentes a
seguem. Se a sua empresa usa essa ferramenta, conte com esse passo no dia a dia.

O passo é uma opção de cada empresa, ligada por padrão: "Aprovar as anotações do
agente antes de valerem", em IA › Memória. Só um administrador da empresa muda. Com
ela desligada, a anotação nova vale na hora, para todos os agentes, sem ninguém
conferir. A troca não mexe nas anotações que já existem.

As pendentes aparecem em IA › Memória, no quadro "Aguardando aprovação", com os
botões Aprovar e Descartar, e a Central mostra um aviso enquanto houver alguma
esperando. O painel de evolução conta a anotação depois de aprovada.

As anotações já ativas continuam valendo, inclusive as antigas. Para revisá-las, abra
IA › Memória, quadro "Aprendizados": elas têm o selo "anotado pelo agente", e o botão
Arquivar tira uma delas do atendimento.

Se você tem uma integração: `GET /api/v1/ai/memory` pode trazer `status: "proposed"`
em `entries`. Pela sessão, a rota pede gerente ou administrador; por token, o papel
de administrador. A ferramenta `crm_save_org_memory` responde com o campo
`pendente_de_aprovacao`: `true` com `status: "proposed"`, ou `false` com
`status: "active"` na empresa que desligou a opção.
