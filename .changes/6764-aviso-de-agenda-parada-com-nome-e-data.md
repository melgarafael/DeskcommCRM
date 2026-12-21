---
impacto: nada_mudou
secao: corrigido
titulo: Aviso de agenda parada diz o nome da agenda e desde quando
---

O aviso de agenda conectada que parou de atualizar saía como "A agenda conectada  não atualiza desde algum tempo..." — sem o nome (o contrato devolvia só a situação da conexão) e com o literal "algum tempo" em qualquer idioma. `fn_agenda_ocupacao_google_do_dono` agora devolve também `connection_id`, `connection_provider` e `connection_last_sync_at`; a coleta monta uma entrada por conexão com `nome` (o provedor: `Google` ou `Microsoft`) e `desde` em ISO, e o painel formata essa data no fuso da agenda (`hoje às HH:mm`, `ontem às HH:mm` ou data curta) ou usa a chave traduzida `algum tempo` quando nunca sincronizou. Duas conexões na mesma situação passam a contar duas no plural; conexão caída continua ocupando e o horário continua bloqueado. A rota REST e a ferramenta MCP publicam a mesma lista.
