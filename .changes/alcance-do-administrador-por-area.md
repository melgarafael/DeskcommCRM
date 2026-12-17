---
impacto: nada_mudou
secao: adicionado
titulo: Administrador com alcance por áreas recusa rotas fora do recorte
---

O vínculo de administrador ganha o campo `alcance`: nulo continua sendo o administrador completo, igual a hoje, e uma lista restringe a pessoa às áreas do catálogo (Atendimento, CRM, Agente de IA, Canais, Análise e Organização). As rotas de canais passam a declarar essa área e respondem 403 `forbidden_area` quando o administrador com limites tenta alcançá-las fora da lista. Atendente, gerente e administrador completo não mudam; as demais áreas entram nas próximas fatias.
