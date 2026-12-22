# Cadastrar contato, abrir negócio e marcar compromisso

Roteiro de escrita: cada passo grava. Faça só o que a pessoa pediu e confira lendo de novo no fim.

## Antes do primeiro passo

`crm_get_guide` sem argumentos devolve `seu_token.papel` e `seu_token.escreve`. Confira antes de prometer qualquer coisa:

- **O token escreve.** Com `escreve: false` nenhuma gravação daqui passa.
- **O papel serve para a agenda.** Cadastrar contato, abrir negócio e mover de etapa aceitam o papel `agent`, que é o de um token criado sem papel declarado. Marcar compromisso (passo 6) pede `ai_operator` ou maior: servem `manager` e `admin`. Com `agent` volta erro de papel insuficiente.
- **A permissão de cadastrar contatos é à parte.** É uma caixa própria do token (`contacts:write`), e papel de administrador não a substitui. O índice não diz se o token a tem: você descobre no passo 2, pela resposta `motivo: sem_escopo_de_escrita`. Não há contorno por aqui. Diga à pessoa que falta essa permissão no token e siga com o que não depende do contato novo.

Marcar compromisso depende ainda de configuração que nenhuma ferramenta daqui altera: um tipo de atendimento ativo, com responsável, e a disponibilidade desse responsável preenchida. O passo 6 diz como reconhecer cada falta.

## Passos

1. **Procurar antes de cadastrar.** `crm_search_contacts` com `{"query": "Maria Souza"}`. Busca por nome, e-mail ou telefone. Devolve `contacts[]` com `id`, `name`, `phone` e `email`, mais `has_more` e `cursor`. Sem `limit` vêm 10 por chamada; o máximo é 50. Contato marcado como pessoal não aparece. Se a pessoa já está cadastrada, guarde o `id` e pule o passo 2.
2. **Cadastrar o contato.** `crm_create_contact` com `{"name": "Maria Souza", "phone_number": "+5511999998888", "email": "maria@lojadamaria.com.br"}`. `name` é obrigatório, e também um entre `phone_number` e `email`. O telefone vai no formato internacional: `+` e só dígitos. Só cadastra: não abre conversa, não cria negócio, não envia mensagem. Leia a resposta:
   - `criado: true`: guarde `contato.id`. Confira `contato.email`: e-mail de domínio reservado para exemplos (`example.com`, `example.org`, `example.net`, e os terminados em `.test`, `.example` ou `.invalid`) é descartado sem aviso, e o contato nasce sem e-mail.
   - `motivo: ja_existe`: o telefone ou o e-mail já é de outro contato e nada foi criado. Se veio `contato`, use o `id` dele. Se não veio, o contato existente é pessoal e está fora da operação: pare e avise.
   - `motivo: sem_identificacao`: faltou telefone e e-mail, ou o único dado era um e-mail de exemplo.
   - `motivo: sem_escopo_de_escrita`: falta a permissão descrita acima.
   - Outro `motivo`: o cadastro não foi feito. Não repita a chamada igual; relate o `motivo`.
3. **Escolher o funil e a etapa.** `crm_list_pipelines`, sem argumentos, devolve `pipelines[]` com `id`, `name` e `is_default` (arquivados ficam de fora). Depois `crm_list_stages` com `{"pipeline_id": "<pipelines[].id>"}` devolve `etapas[]` na ordem do quadro, com `id`, `name`, `is_won` e `is_lost`. Sem funil ou etapa ditos pela pessoa, pergunte.
4. **Abrir o negócio.** `crm_create_lead` com `{"pipeline_id": "<pipelines[].id do passo 3>", "stage_id": "<etapas[].id do passo 3>", "title": "Maria Souza - plano anual", "contact_id": "<id do contato>", "value_cents": 150000}`. `value_cents` é em centavos: 150000 são 1.500,00. Sem `currency`, vale a moeda da organização. `contact_id` é opcional. Devolve `lead`, com `id`, `status` (`open`) e `stage_id`. Recusas:
   - `erro: funil_obrigatorio` ou `erro: funil_e_etapa_juntos`: mande `pipeline_id` e `stage_id`, os dois.
   - `erro: item_obrigatorio`: este funil só recebe negócio ligado a um item de uma consulta externa. Este roteiro não cobre: avise a pessoa.
   - Voltam como erro, com a frase que explica: etapa que não é do funil informado, campo obrigatório da etapa sem valor (a frase lista os campos), contato inexistente ou pessoal, responsável que não é atendente ativo.
   - `campos_nao_gravados` junto de `lead`: o negócio foi criado, mas esses campos personalizados ficaram de fora. Leia `erro_de_ensino`.
5. **Mover de etapa.** `crm_move_lead_stage` com `{"lead_id": "<lead.id do passo 4>", "to_stage_id": "<etapas[].id do passo 3>"}`. Só entre etapas do mesmo funil. Devolve `lead` já com o `stage_id` novo. Etapa com `is_won` fecha o negócio como ganho e etapa com `is_lost` fecha como perdido: confirme com a pessoa antes. Voltam como erro, com a frase que explica:
   - campo obrigatório da etapa de destino sem valor;
   - etapa de perda sem `lost_reason`. O motivo tem de ser um da lista do funil, e nenhuma ferramenta daqui devolve essa lista: pergunte à pessoa o motivo como está cadastrado na tela Etapas do funil;
   - funil que pede motivo do ganho: mande `won_reason`;
   - negócio já fechado num funil que não reabre negócio fechado;
   - outra alteração no mesmo instante: leia o negócio de novo antes de repetir.
6. **Marcar compromisso.** São três chamadas, e a marcação exige um contato.
   1. `crm_list_event_types`, sem argumentos. Devolve `tipos[]`, só os ativos, com `slug`, `nome`, `duracao_minutos` e `precisa_confirmacao`. As próximas chamadas pedem o `slug`: nunca invente um. Lista vazia sem `motivo` quer dizer que não há tipo ativo: pare e avise.
   2. `crm_find_free_slots` com `{"event_type_slug": "<tipos[].slug>", "dias_a_frente": 7}`. Devolve `horarios[]` com `dia`, `inicio`, `fim` e `quando` (a hora local), mais `ha_mais` e `publicou_horarios`. A lista corta em `limite` (sem ele, 24; o máximo é 50): `ha_mais: true` avisa que há horários fora dela. Sem `dias_a_frente` o período é de 14 dias; o máximo é 62. Para um dia só, troque `dias_a_frente` por `dia`, no formato AAAA-MM-DD. Lista vazia tem três leituras:
      - com `motivo`, a consulta foi recusada. `jornada_mal_configurada`: a disponibilidade do responsável não foi preenchida ou está com erro; quem conserta é uma pessoa, na tela Equipe, aba Atendimento. `sem_responsavel`: o tipo não tem responsável; passe `owner_user_id` com um `user_id` de `crm_list_team_members` ou peça que definam o responsável do tipo. `tipo_desconhecido`: o `slug` não existe. `tipo_desativado` e `tipo_de_sistema_externo`: este tipo não se marca por aqui. `data_no_passado`: o `dia` já passou. `erro_interno`: a consulta falhou; não conclua nada;
      - sem `motivo` e com `publicou_horarios: false`: o responsável não tem horário publicado. Não é agenda cheia;
      - sem `motivo` e com `publicou_horarios: true`: não há vaga no período pedido.
   3. `crm_book_appointment` com `{"event_type_slug": "<tipos[].slug>", "starts_at": "<horarios[].inicio>", "contact_id": "<id do contato>"}`. Copie `starts_at` de `inicio`, sem reescrever. Leia a resposta:
      - `marcado: true`, com `compromisso` (guarde `compromisso.id`). Com `aguarda_confirmacao: true` o horário está reservado e alguém da equipe ainda precisa aprovar: diga "reservado, aguardando confirmação", nunca "confirmado".
      - `marcado: false` com `motivo`. `agenda_horario_indisponivel` ou `agenda_fora_da_jornada`: consulte os horários de novo e use outro. `agenda_disponibilidade_invalida`: a mesma falta de `jornada_mal_configurada`. `agenda_sem_responsavel` e `agenda_tipo_desativado`: como na consulta. `not_found`: a frase fala em compromisso, mas aqui a causa provável é o `contact_id`; confira com `crm_get_contact`. `internal_error`: não repita; avise a pessoa.

## Conferir e relatar

- Negócio: `crm_get_lead` com `{"lead_id": "<lead.id do passo 4>"}` e leia `lead.stage` e `lead.status`.
- Compromisso: `crm_list_appointments` com `{"contact_id": "<id do contato>"}` e procure o `id` guardado em `compromissos[]`, com `quando` e `situacao`.
- Diga o que foi gravado, com o id de cada coisa, e o que não foi e por quê, usando o `motivo` ou a frase do erro. Passo recusado por configuração (permissão do token, disponibilidade, responsável do tipo) fica com a pessoa: diga onde se resolve e não tente outro caminho.
