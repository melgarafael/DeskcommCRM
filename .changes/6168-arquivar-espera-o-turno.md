---
impacto: nada_mudou
secao: corrigido
titulo: Arquivar a conversa de um negócio perdido espera o atendimento da IA terminar
---

A regra "negócio perdido → arquivar a conversa" podia arquivar a conversa no meio de um turno da IA — quando era o próprio agente que dava o negócio como perdido — e o turno morria sem enviar a resposta: o cliente ficava sem retorno e a conversa saía da caixa de entrada. Agora o arquivamento espera: enquanto houver atendimento em curso para o contato, a regra fica em espera na aba Atividade (com o motivo escrito) e arquiva assim que o turno termina. Nada muda para quem não tem a regra, nem para o arquivamento feito com o atendimento parado.

Contribuição de @webtecnica (#6168).
