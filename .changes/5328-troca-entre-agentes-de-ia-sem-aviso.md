---
impacto: nada_mudou
secao: corrigido
titulo: A passagem entre agentes de IA deixa de pedir ao agente que anuncie a troca ao cliente
---

Quando um agente de IA passava a conversa para outro agente do mesmo número (ferramenta de passagem entre agentes do roteador), a própria ferramenta pedia ao modelo para avisar o cliente antes e, se ainda não tivesse avisado, avisar depois. O aviso podia soar como uma transferência para uma pessoa, e segundos depois o cliente continuava falando com outra IA.

Agora a ferramenta instrui o agente a não anunciar a troca e a seguir o atendimento. A passagem para uma pessoa da equipe não muda: o aviso ao cliente continua saindo como antes. A frase cadastrada no roteador para a troca automática também continua opt-in e desligada por padrão.

Contribuição de @webtecnica, a partir da issue #5328.
