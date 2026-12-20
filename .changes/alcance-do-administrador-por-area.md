---
impacto: nada_mudou
secao: adicionado
titulo: Administrador com alcance por áreas recusa rotas fora do recorte
---

O vínculo de administrador ganha o campo `alcance`: nulo continua sendo o administrador completo, igual a hoje, e uma lista restringe a pessoa às áreas do catálogo (Atendimento, CRM, Agente de IA, Canais, Análise e Organização). Rotas e conferências de banco sem área declarada continuam recusando o administrador com limites — inclusive as rotas de atendente e de leitura — e as de canais (rotas, policies de escrita de `channel_sessions` e RPCs de conexão/roteamento) passam a declarar a área, respondendo 403 `forbidden_area` ou `routing_forbidden`/`connection_forbidden` quando o administrador com limites tenta alcançá-las fora da lista. Atendente, gerente e administrador completo não mudam; as demais áreas entram nas próximas fatias.
