---
impacto: nada_mudou
secao: corrigido
titulo: Aviso de agendamento valida o modelo antes de gravar e audita mutações parciais
---

`PUT /api/v1/agenda/aviso` agora confere `modelo_id` contra a conexão de destino antes da gravação principal (impedindo trocar de conexão deixando o modelo antigo salvo com erro 422) e registra a entrada em `api_audit_log` quando uma etapa posterior recusa, marcando `parcial: true`, `etapa_recusada` e `erro_codigo` (#7593).
