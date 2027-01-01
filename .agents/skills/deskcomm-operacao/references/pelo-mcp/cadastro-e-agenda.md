# Cadastrar contato, abrir negócio e marcar compromisso

Roteiro de escrita. Faça só o que a pessoa pediu e confira lendo de novo no fim.

## Antes do primeiro passo

`crm_get_guide` sem argumentos devolve `seu_token.papel` e `seu_token.escreve`:

- **O token escreve.** Com `escreve: false` nenhuma gravação daqui passa.
- **Papel.** Contato, negócio e etapa aceitam `agent`, o papel do token sem papel declarado. Marcar compromisso pede `ai_operator`, `manager` ou `admin`; com `agent` volta erro de papel insuficiente.
- **Cadastrar contato pede permissão à parte** (`contacts:write`); papel de administrador não a substitui. O índice não mostra se o token a tem: aparece no passo 2, como `motivo: sem_escopo_de_escrita`. Sem contorno: avise a pessoa e siga com o que não depende do contato novo.

Marcar compromisso exige ainda um tipo de atendimento ativo, com responsável e disponibilidade preenchida. Nenhuma ferramenta daqui configura isso.

**Estas gravações podem falar com o cliente.** Abrir negócio, mover de etapa e marcar compromisso disparam o que a empresa configurou: mensagens de acompanhamento, lembrete do compromisso na conversa do cliente, regra automática que envia mensagem, e-mail ou aviso a outro sistema. `crm_list_stages` com `{"pipeline_id": "<pipelines[].id>", "incluir_fluxos": true}` mostra em `etapas[].fluxos` o acompanhamento que cada etapa arma. `crm_list_automation_rules`, sem argumentos, mostra as regras e o `trigger_event` de cada uma. Lembrete nenhuma leitura mostra. Avise a pessoa antes dos passos 4, 5 e 6.

## Passos

1. **Procurar antes de cadastrar.** `crm_search_contacts` com `{"query": "Maria Souza"}`. Busca por nome, e-mail ou telefone e não perdoa grafia: "Sousa" não acha "Souza". Sem resultado pelo nome, busque pelo telefone ou pelo e-mail. Devolve `contacts[]` (`id`, `name`, `phone`, `email`) e `has_more`. Sem `limit` vêm 10; o máximo é 50. Contato marcado como pessoal não aparece. Achou? Guarde o `id` e pule o passo 2.
2. **Cadastrar o contato.** `crm_create_contact` com `{"name": "Maria Souza", "phone_number": "+5511999998888", "email": "maria@lojadamaria.com.br"}`. Obrigatórios: `name` e um entre `phone_number` e `email`. Telefone no formato internacional: `+` e só dígitos. Só cadastra: não abre conversa, não cria negócio, não envia mensagem. Leia a resposta:
   - `criado: true`: guarde `contato.id`.
   - `motivo: ja_existe`: telefone ou e-mail já é de outro contato; nada foi criado. Com `contato` na resposta, use o `id` dele. Sem ele, o existente é pessoal, fora da operação: pare e avise.
   - Outro `motivo` (como `sem_identificacao`, sem telefone nem e-mail): nada foi cadastrado. Não repita igual; relate o `motivo`.
3. **Escolher o funil e a etapa.** `crm_list_pipelines`, sem argumentos, devolve `pipelines[]` com `id`, `name`, `is_default`, `motivos_de_perda[]` e `campos[]`, os campos personalizados do funil, cada um com `key` e `label`. Depois `crm_list_stages` com `{"pipeline_id": "<pipelines[].id>"}` devolve `etapas[]` com `id`, `name`, `slug`, `is_won` e `is_lost`. Sem funil ou etapa ditos pela pessoa, pergunte.
4. **Abrir o negócio.** `crm_create_lead` com `{"pipeline_id": "<pipelines[].id do passo 3>", "stage_id": "<etapas[].id do passo 3>", "title": "Maria Souza - plano anual", "contact_id": "<id do contato>", "value_cents": 150000}`. `value_cents` é em centavos, na moeda da organização. Campo personalizado vai em `custom_fields`, só com `key` que está em `campos[]` do passo 3: chave que não existe é gravada sem aviso. Devolve `lead`, com `id`, `status` (`open`) e `stage_id`. Recusas:
   - `erro: funil_obrigatorio` ou `erro: funil_e_etapa_juntos`: mande `pipeline_id` e `stage_id`, os dois.
   - Voltam como erro, numa frase: etapa de outro funil, campo obrigatório da etapa sem valor, contato inexistente ou pessoal.
5. **Mover de etapa.** `crm_move_lead_stage` com `{"lead_id": "<lead.id do passo 4>", "to_stage_id": "<etapas[].id do passo 3>"}`. Só dentro do mesmo funil; nenhuma ferramenta daqui leva a outro. Devolve `lead` com o `stage_id` novo. Confirme com a pessoa antes de fechar ou reabrir: etapa com `is_won` fecha como ganho, com `is_lost` como perdido, e negócio fechado movido para etapa aberta é reaberto sem aviso. As recusas voltam como erro, numa frase que às vezes aponta a tela ou um endereço que você não alcança. O caminho por aqui:
   - campo obrigatório da etapa de destino sem valor;
   - etapa de perda: mande `lost_reason`. Vale um código fixo (`price`, `no_response`, `other`) ou um motivo da lista própria do funil, escrito igual. O nome de tela de um código fixo ("Preço") é recusado. A lista é `motivos_de_perda[].label` (passo 3);
   - funil que pede motivo do ganho: mande `won_reason`;
   - funil que retoma negócio fechado como novo: mover não reabre. `crm_retomar_lead` com `{"lead_id": "<lead.id do passo 4>"}` abre um negócio novo com o mesmo contato e não altera o original.
6. **Marcar compromisso.** São três chamadas, e a marcação exige um contato. Marque antes de fechar o negócio: o compromisso se liga ao negócio aberto do contato e o move para a etapa de `slug` `agendado` (`agendamento-solicitado` se aguarda confirmação), quando o funil a tem. Sem negócio aberto ele é marcado e fica solto, com `lead_ids` vazio em `crm_list_appointments`.
   1. `crm_list_event_types`, sem argumentos. Devolve `tipos[]`, só os ativos, com `slug`, `nome`, `duracao_minutos` e `precisa_confirmacao`. Lista vazia sem `motivo`: não há tipo ativo; pare e avise.
   2. `crm_find_free_slots` com `{"event_type_slug": "<tipos[].slug>", "dias_a_frente": 7}`. Devolve `horarios[]` com `dia`, `inicio`, `fim` e `quando`, mais `ha_mais` e `publicou_horarios`. A lista corta em `limite` (sem ele, 24; o máximo é 50): `ha_mais: true` avisa que há horários fora dela. Lista vazia tem três leituras:
      - com `motivo`, a consulta foi recusada. `jornada_mal_configurada`: a disponibilidade do responsável não foi preenchida ou tem erro; uma pessoa conserta na tela Equipe, aba Atendimento. `sem_responsavel`: passe `owner_user_id` com um `user_id` de `crm_list_team_members` ou peça que definam o responsável do tipo. `tipo_desconhecido`, `tipo_desativado` e `tipo_de_sistema_externo`: este tipo não se marca por aqui. `erro_interno`: não conclua nada;
      - sem `motivo` e com `publicou_horarios: false`: o responsável não tem horário publicado; não é agenda cheia;
      - sem `motivo` e com `publicou_horarios: true`: não há vaga no período pedido.
   3. `crm_book_appointment` com `{"event_type_slug": "<tipos[].slug>", "starts_at": "<horarios[].inicio>", "contact_id": "<id do contato>"}`. Copie `starts_at` de `inicio`, sem reescrever. Leia a resposta:
      - `marcado: true`, com `compromisso` (guarde `compromisso.id`). Com `aguarda_confirmacao: true` o horário está reservado e alguém da equipe ainda precisa aprovar: diga "reservado, aguardando confirmação", nunca "confirmado".
      - `marcado: false` com `motivo`. `agenda_horario_indisponivel`: o horário não está livre (ocupado, fora do expediente ou já passou); consulte de novo e use outro. `agenda_fora_da_jornada`: o responsável não publicou horários; consultar de novo não resolve. `agenda_disponibilidade_invalida`: a mesma falta de `jornada_mal_configurada`. `agenda_sem_responsavel`, `agenda_tipo_desativado`, `agenda_tipo_de_sistema_externo` e `tipo_desconhecido`: como na consulta. `not_found`: confira o `contact_id` com `crm_get_contact`. Outro `motivo`, inclusive `internal_error`: não repita; relate o `motivo` como veio e pare.

## Conferir e relatar

- Negócio: `crm_get_lead` com `{"lead_id": "<lead.id do passo 4>"}` e leia `lead.stage` e `lead.status`.
- Compromisso: `crm_list_appointments` com `{"contact_id": "<id do contato>"}` e procure o `id` guardado em `compromissos[]`, com `quando`, `situacao` e `lead_ids`.
- Diga o que foi gravado, com o id de cada coisa, e o que não foi e por quê. Recusa por configuração fica com a pessoa: diga onde se resolve e não tente outro caminho.
