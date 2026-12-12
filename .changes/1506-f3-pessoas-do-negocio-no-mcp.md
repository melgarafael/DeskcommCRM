---
impacto: capacidade_nova
secao: adicionado
titulo: O agente enxerga e vincula as outras pessoas do negócio
---

O negócio guarda um contato principal, e as outras pessoas que participam dele
— o responsável financeiro, o passageiro, quem paga — viravam texto na
descrição. O schema já previa o vínculo (`crm_lead_links` com
`target_kind='contact'`), e a tela já o lia e escrevia; o contrato para agentes
era a última fatia da #1506.

Agora `crm_get_lead` devolve também `contatos_relacionados` (âncora, nome e
papel de cada pessoa), sempre **depois** das guardas que já existiam: a
organização conferida e, em conversa de atendimento, o contato do turno. E a
ferramenta nova `crm_link_contact_to_lead` vincula e desvincula participante com
papel, usando o mesmo módulo da rota — de modo que as três defesas valem nos
dois caminhos: contato de outra organização é recusado sem gravar, o contato
principal não vira participante de si mesmo e o anonimizado continua marcado.
A trilha é a mesma (`lead.participant_added` / `lead.participant_removed`), e o
papel vai só como "havia papel" — nunca o texto livre.

Contribuição de @webtecnica (#1506).
