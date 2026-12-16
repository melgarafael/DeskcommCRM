# Spec: Sales Engagement para DeskcommCRM (baseado no Meetime Flow)

**Data:** 16/12/2026
**Referencia principal:** Meetime Flow (meetime.com.br), HubSpot Sales Hub, screenshots do tour interativo, blogs
**Destino:** DeskcommCRM (Next.js + Supabase + WAHA + Resend)
**Atualizado:** 16/12/2026 - refinamento de automacao (email/WhatsApp auto-send) + ideias HubSpot

---

## SPEC-SE-001: Cadencias de Prospeccao

### Descricao
Sequencias pre-programadas de atividades multicanal (e-mail, ligacao, WhatsApp, LinkedIn, Instagram) organizadas por dia, com enrollment automatico de leads e avanco de passos.

### Referencia Meetime
- Tela "Cadencias" com tabela: Nome, Tipo (Inbound/Outbound), Total leads, Esperando Inicio, Em Execucao, Finalizados, Ganhos/% (screenshot 3)
- Dentro da cadencia: lista de atividades por dia (Dia 1, Dia 2, Dia 4...) com tipo e nome (screenshot 4)
- Categorias na sidebar: Social Point (Conexao LinkedIn, Instagram, Msg LinkedIn, Msg WhatsApp), E-mail (breakup, follow-up, frio #1, inbound #1)
- Abas: "Padrao" (5 cadencias) e "E-mail Automatico" (1 cadencia)
- Filtros: Status, Prioridade, Foco, Participantes

### Modelo de dados (proposta)

```
cadences
  id: uuid PK
  organization_id: uuid FK
  name: text
  type: enum('inbound', 'outbound')
  priority: enum('alta', 'media', 'baixa')
  status: enum('ativa', 'pausada', 'arquivada')
  is_automatic: boolean (cadencia so de email automatico vs padrao mista)
  created_by: uuid FK (user)
  created_at, updated_at

cadence_steps
  id: uuid PK
  cadence_id: uuid FK
  day_number: int (dia relativo: 1, 2, 4, 7, 10...)
  step_order: int (ordem dentro do mesmo dia)
  activity_type: enum('email', 'phone_call', 'whatsapp', 'linkedin_connection', 'linkedin_message', 'instagram', 'social_point', 'research')
  template_id: uuid FK nullable (template da atividade)
  is_automatic: boolean (default: true para email/whatsapp, false para phone/social/research)
  send_at_time: time nullable (horario de disparo automatico, ex: '09:00'. Se null, usa horario do enrollment)
  delay_minutes: int default 0 (atraso adicional apos o dia base)
  created_at

cadence_enrollments
  id: uuid PK
  cadence_id: uuid FK
  lead_id: uuid FK
  contact_id: uuid FK nullable
  enrolled_by: uuid FK (user ou regra)
  enrolled_at: timestamp
  status: enum('waiting_start', 'in_progress', 'finished', 'won', 'lost', 'paused')
  current_step_id: uuid FK nullable
  next_activity_at: timestamp nullable
  finished_at: timestamp nullable
  loss_reason: text nullable
  completed_steps: int default 0
  total_steps: int

cadence_activities
  id: uuid PK
  enrollment_id: uuid FK
  step_id: uuid FK
  lead_id: uuid FK
  assigned_to: uuid FK (SDR)
  status: enum('pending', 'done', 'skipped', 'overdue', 'failed', 'sending')
  is_automatic: boolean (copiado do step no momento da criacao)
  scheduled_for: timestamp (data + hora exata de disparo)
  executed_at: timestamp nullable
  failed_at: timestamp nullable
  failure_reason: text nullable (ex: 'email_bounce', 'whatsapp_undelivered', 'rate_limited')
  retry_count: int default 0
  result: jsonb nullable (detalhes da execucao)
  created_at
```

### Regras de negocio
1. Ao enrollar lead em cadencia, criar todas as `cadence_activities` com datas calculadas (dia 1 = hoje, dia 2 = amanha, dia 4 = +3d, etc.)
2. Dias uteis opcionais (config da cadencia)
3. Lead so pode estar em UMA cadencia ativa por vez (evitar spam)
4. Ao marcar atividade como "done", avancar para proximo passo
5. Se lead responder (email aberto/respondido, WhatsApp respondido), pode acionar gatilho (pausar cadencia, mover para cadencia mista)
6. Motivos de saida: ganho, perdido (sem contato, sem interesse, sem fit, timing), pausado

### Canais suportados no MVP
- **Email (AUTOMATICO):** cadencias de email disparam sozinhas no dia/hora agendado, sem acao do SDR. Template ja salvo no step. Usa Resend + SMTP via lib/email/roteador.ts. Rate limit 200/h/org.
- **WhatsApp (AUTOMATICO):** cadencias de WhatsApp disparam sozinhas no dia/hora agendado, sem acao do SDR. Template ja salvo no step. Usa WAHA via lib/waha/. Respeitar janela 8h-20h BRT.
- **Ligacao (MANUAL com colinha):** SDR executa a ligacao. Template de roteiro ("colinha") visivel na tela durante a chamada com instrucoes passo a passo. Usa cold-call existente (lib/cold-call/).
- LinkedIn: manual (SDR marca como feito, sem automacao)
- Instagram: manual

### Automacao: regras obrigatorias
1. Steps de email com `is_automatic = true` disparam via cron/worker. SDR NAO precisa clicar "Executar".
2. Steps de WhatsApp com `is_automatic = true` disparam via cron/worker. SDR NAO precisa clicar "Executar".
3. Steps de ligacao sao SEMPRE manuais. SDR clica "Executar" e ve o roteiro/colinha na tela.
4. Steps de social point (LinkedIn, Instagram) sao SEMPRE manuais.
5. Cadencia mista pode ter steps automaticos (email/whatsapp) e manuais (ligacao/social) intercalados.
6. Worker de disparo roda a cada 5 minutos, verifica `cadence_activities` com `scheduled_for <= NOW()` e `is_automatic = true` e `status = 'pending'`.
7. Se disparo falhar (email bounce, WhatsApp nao entregue), marcar como `failed` e notificar SDR.

### Fora do MVP
- Gatilhos por engajamento (abriu email -> move pra cadencia mista automaticamente)
- LinkedIn/Instagram automatizados
- Adaptacao automatica do canal com base no engajamento (inspirado HubSpot)

---

## SPEC-SE-002: Templates por Tipo de Atividade

### Descricao
Modelos padronizados por tipo de atividade com campos dinamicos do lead/contato, editaveis caso a caso para personalizacao.

### Referencia Meetime
- Screenshot 5: "Editar atividade de ligacao" com campos dinamicos drag-and-drop
- Campos disponiveis do Lead: PRIMEIRO NOME, NOME COMPLETO, EMPRESA, CARGO, SITE, ESTADO, CIDADE, EMAIL, TELEFONE, CONVERSAO, VENDEDOR NO CRM, TIPO DE TAMPA, NUMERO DE FUNCIONARIOS, NUMERO DE SDRS, CRM
- Campo Vendedor: NOME DO VENDEDOR
- Secao "Instrucoes" com rich text: 1. Abertura, 2. Exploracao, etc.
- Fonte e tamanho configuravel, emojis, links, imagens

### Modelo de dados (proposta)

```
activity_templates
  id: uuid PK
  organization_id: uuid FK
  name: text (ex: "Ligacao outbound", "E-mail frio #1")
  activity_type: enum (mesmo enum de cadence_steps)
  category: text nullable (ex: "Social Point", "E-mail")
  subject: text nullable (para email)
  body: text (corpo com {{variaveis}})
  instructions: text nullable (roteiro para ligacao/social)
  is_default: boolean
  created_by: uuid FK
  created_at, updated_at
```

### Variaveis dinamicas disponiveis
Mapeadas do lead/contato do DeskcommCRM:

| Variavel | Campo no banco |
|---|---|
| {{primeiro_nome}} | contacts.first_name |
| {{nome_completo}} | contacts.first_name + contacts.last_name |
| {{empresa}} | leads.company_name ou contacts.company |
| {{cargo}} | contacts.job_title |
| {{email}} | contacts.email |
| {{telefone}} | contacts.phone |
| {{cidade}} | contacts.city |
| {{estado}} | contacts.state |
| {{site}} | leads.website |
| {{vendedor}} | users.name (assigned_to) |
| {{pipeline}} | crm_pipelines.name |
| {{estagio}} | crm_stages.name |

### UI
- Painel lateral na tela de cadencia com lista de templates por categoria
- Editor rich text com barra de variaveis (clique ou arraste para inserir)
- Preview com dados reais do lead antes de enviar

---

## SPEC-SE-003: Tela de Execucao Diaria do SDR

### Descricao
Dashboard central do SDR com todas as atividades do dia, progresso, objetivo diario e check-in. E a tela onde o SDR passa o dia inteiro trabalhando.

### Referencia Meetime
- Screenshot 7: "Check-in de atividades diarias" com botao "Iniciar atividades"
- Screenshot 8: "Meu progresso hoje: 0/40 atividades", barra de progresso, "Objetivo diario (50)"
- Screenshot 9: Tabela de atividades com colunas: Atividade, Cadencia, Passo, Lead (avatar+nome+empresa), botao "Executar"
- Filtros: Status, Atividade, Cadencia, Passo, Lista de Importacao
- Busca por nome/email/telefone
- Abas: "Execucao" e "Power Dialer"
- Banner topo: "Voce esta prospectando 10 leads e existem 5 leads disponiveis para serem iniciados"
- Toggle "Modo Execucao rapida" com config (engrenagem)

### Modelo de tela (proposta DeskcommCRM)

```
/app/prospecting (nova rota)

Layout:
+--------------------------------------------------+
| Banner: X leads em prospeccao, Y disponiveis      |
|                               [Iniciar novos leads]|
+--------------------------------------------------+
| Meu progresso hoje    |  Objetivo diario (N)      |
| [====>          ] X/Y |  [trofeu]                 |
| Finalizado  Pendente  |  Adicione atividades...   |
+--------------------------------------------------+
| [Execucao] [Power Dialer]    Modo Exec. Rapida [x]|
+--------------------------------------------------+
| Filtros: Status | Atividade | Cadencia | Passo    |
| Busca: [nome, email ou telefone]                   |
+--------------------------------------------------+
| LEADS AGUARDANDO PRIMEIRA LIGACAO (N)              |
|   Lead1 | Cadencia X | Passo 1 | [Executar]       |
+--------------------------------------------------+
| ATIVIDADES (N)                                     |
|   Conexao LinkedIn | Cadencia Outbound | Passo 1  |
|     Victor Hugo - Tesla              [Executar] v  |
|   Ligacao outbound | Cadencia Outbound | Passo 2  |
|     Victor Hugo - Tesla              [Executar] v  |
|   E-mail outbound #1 | Cadencia Outbound | Passo 3|
|     Victor Hugo - Tesla              [Executar] v  |
+--------------------------------------------------+
```

### Fluxo "Executar" atividade (atividades MANUAIS)
Atividades automaticas (email/WhatsApp) NAO aparecem como "Executar" - sao disparadas pelo worker.
O SDR so executa manualmente: ligacoes, social points e pesquisa.

1. SDR clica "Executar"
2. Abre painel lateral ou modal com:
   - Dados do lead (nome, empresa, cargo, telefone, email)
   - Historico resumido do lead (ultimos touchpoints)
   - Timeline de atividades ja executadas nessa cadencia (incluindo emails/WhatsApp automaticos ja enviados)
   - Acoes: Marcar como feito | Pular | Reagendar
   - **Para ligacao (COLINHA OBRIGATORIA):**
     - Roteiro completo visivel na tela durante toda a chamada
     - Dividido em secoes: 1. Abertura, 2. Exploracao, 3. Objecoes, 4. Fechamento
     - Variaveis do lead ja substituidas ({{primeiro_nome}}, {{empresa}}, etc.)
     - Botao ligar + bloco de anotacoes ao lado do roteiro
     - Sugestao de proximas perguntas com base no estagio da conversa (futuro: IA)
   - **Para social point:** instrucoes passo a passo + checkbox "feito"
   - **Para pesquisa:** instrucoes + campo de anotacoes
3. Ao concluir, avanca automaticamente para proxima atividade manual
4. Barra inferior pos-atividade: [+Agendar atividade extra] [Ganho] [Perdido]

### Visibilidade de atividades automaticas
- Emails e WhatsApps automaticos aparecem na timeline do lead como "Enviado automaticamente"
- SDR pode ver o conteudo que foi enviado clicando na atividade
- Se o envio falhou, aparece badge vermelho "Falha no envio" com opcao de reenviar manualmente
- Dashboard mostra contadores: X emails enviados automaticamente hoje, Y WhatsApps enviados

### Modo Execucao Rapida (screenshot 12)
- Agrupa atividades do mesmo tipo (ex: "9 ligacoes restantes")
- Ao concluir uma, transita automaticamente pro proximo lead
- Navegacao: "1 de 9", setas < >
- Ideal para batch de ligacoes ou batch de emails

---

## SPEC-SE-004: Discador / Ligacoes

### Descricao
Funcionalidade de ligacao integrada na tela de execucao com roteiro, anotacoes e gravacao.

### Referencia Meetime
- Screenshot 10: Painel do lead (Victor Hugo - Tesla) com timeline + discador + roteiro
- Timeline mostra: Conexao LinkedIn (feita), Ligacao outbound (AGORA) com roteiro completo
- Roteiro: 1. Abertura (apresentacao), 2. Exploracao (perguntas calibradas)
- Discador: teclado numerico + "Realizar Ligacao" + "Bina inteligente ativa"
- Screenshot 11: Durante chamada - origem "Bina inteligente", status "Chamando telefone destino", bloco de anotacoes, botoes [Salvar gravacao] [Encerrar Ligacao] [Relatar problema]
- Screenshot 12: Pos-chamada - "Atividade completada: Ligacao (Victor Hugo)", barra inferior [+Agendar atividade extra] [Ganho] [Perdido]
- Bina inteligente: numero do SDR assume DDD do lead destino

### Proposta DeskcommCRM

**Fase 1 (MVP) - Colinha + Click-to-call:**
- Integrar cold-call existente (lib/cold-call/) na tela de execucao
- **COLINHA SEMPRE VISIVEL:** ao clicar "Executar" numa ligacao, o painel mostra:
  - Roteiro completo do template (campo `instructions` do activity_template)
  - Dividido em blocos clicaveis: Abertura > Exploracao > Objecoes > Fechamento
  - Dados do lead ja injetados nas variaveis ({{primeiro_nome}}, {{empresa}}, etc.)
  - Bloco de anotacoes ao lado para o SDR escrever durante a ligacao
  - Historico do lead visivel (ultimos emails enviados, WhatsApps, ligacoes anteriores)
- Click-to-call via WhatsApp (ja funciona com WAHA) ou telefone nativo
- Layout da colinha:

```
+---------------------------------------+---------------------------+
| ROTEIRO (template preenchido)         | DADOS DO LEAD             |
| ===========================           | Nome: Joao Silva          |
| [1. ABERTURA]                         | Empresa: Acme Ltda        |
| "Ola Joao, aqui e [vendedor] da      | Cargo: Diretor Comercial  |
|  IT Booster. Vi que voces na Acme..." | Tel: (61) 9xxxx-xxxx      |
|                                       | Email: joao@acme.com      |
| [2. EXPLORACAO]                       |---------------------------+
| "Como voces fazem hoje a gestao de    | HISTORICO                 |
|  clientes? Usam algum CRM?"          | - Email frio #1 (dia 1)  |
|                                       | - WhatsApp intro (dia 3)  |
| [3. OBJECOES COMUNS]                  | - [AGORA] Ligacao (dia 5) |
| "Ja temos sistema" -> "Entendo. O    |                           |
|  que percebemos e que..."             +---------------------------+
|                                       | ANOTACOES                 |
| [4. FECHAMENTO]                       | [                       ] |
| Se qualificado: agendar demo          | [                       ] |
| Se nao: agradecer + manter no radar   | [                       ] |
+---------------------------------------+---------------------------+
| [Marcar como feito] [Pular] [Reagendar] [Ganho] [Perdido]        |
+-------------------------------------------------------------------+
```

**Fase 2:** Integrar Twilio/Telnyx para VoIP SIP real com Bina inteligente. WebRTC no browser.
**Fase 3:** Integrar voice AI agent (Retell/LiveKit) para ligacoes automatizadas.

---

## SPEC-SE-005: Dashboard e Metricas de Prospeccao

### Descricao
Paineis com KPIs especificos de pre-venda para gestores acompanharem o time de SDRs.

### Referencia Meetime
- Screenshot dashboard: "Visao geral", periodo, cadencias, usuarios
- Grafico de linha: Oportunidades geradas vs Meta ao longo do mes
- KPIs: Oportunidades no mes (30), Meta (25), 20% acima do previsto
- Ranking de SDRs: Leads Finalizados, [outro KPI], Taxa de Conversao
- Screenshots metas: Modal "Metas Julho" com Meta de Oportunidades (25), Meta de Taxa de Conversao (7.5%), por usuario (Djanira: 13, Francisco: 12)
- Estimativa de esforco automatica: "Sera necessario finalizar 330 leads e realizar uma media de 60 atividades diarias por SDR"

### Metricas a implementar

| Metrica | Calculo | Fonte |
|---|---|---|
| Oportunidades geradas | COUNT leads ganhos (cadence_enrollments.status = 'won') no periodo | cadence_enrollments |
| Leads finalizados | COUNT enrollments finalizados (won + lost) | cadence_enrollments |
| Taxa de conversao | ganhos / finalizados * 100 | cadence_enrollments |
| Media de atividades diarias | COUNT cadence_activities.status='done' / dias uteis | cadence_activities |
| Taxa de resposta email | emails respondidos / emails enviados * 100 | email tracking (futuro) |
| Taxa conexao ligacao | ligacoes conectadas / ligacoes totais * 100 | cadence_activities + cold_call |
| Ligacoes significativas | ligacoes com avanco / ligacoes conectadas * 100 | cadence_activities |
| Tempo medio SLA inbound | AVG(first_activity_at - enrolled_at) para inbound | cadence_enrollments + cadence_activities |

### Modelo de dados adicional

```
sdr_goals
  id: uuid PK
  organization_id: uuid FK
  user_id: uuid FK
  month: date (primeiro dia do mes)
  opportunity_goal: int (meta de oportunidades)
  conversion_rate_goal: decimal (meta de taxa conversao, ex: 7.5)
  created_at, updated_at
```

### Formula estimativa de esforco
```
leads_necessarios = opportunity_goal / (conversion_rate_goal / 100)
atividades_diarias_por_sdr = (leads_necessarios * media_passos_cadencia) / dias_uteis_mes / num_sdrs
```

### UI do Dashboard
```
/app/prospecting/dashboard

+------------------------------------------+
| Visao geral   [periodo] [cadencias] [SDRs]|
+------------------------------------------+
| [30]              | Grafico linha:        |
| Oportunidades     | Oportunidades vs Meta |
| Meta: 25          | ao longo do mes       |
| +20% acima        |                       |
+------------------------------------------+
| Ranking                                   |
| SDR | Leads Final. | Atividades | Conv.%  |
| Ana |     45       |    320     | 12.0%   |
| Bob |     38       |    280     |  9.5%   |
+------------------------------------------+
```

---

## SPEC-SE-006: Fit Score (Priorizacao de Leads)

### Descricao
Pontuacao de leads com base em criterios definidos pela organizacao. SDRs priorizam leads com maior fit.

### Referencia Meetime
- "Defina criterios para pontuar seus leads de maior fit. Dessa forma, os SDRs priorizam os leads com maior chance de conversao."

### Proposta
Ja existe no DeskcommCRM o campo `score` em leads (lead scoring do agente IA). Expandir para:

```
fit_score_rules
  id: uuid PK
  organization_id: uuid FK
  field: text (ex: 'num_employees', 'industry', 'city')
  operator: enum('equals', 'contains', 'gt', 'lt', 'in')
  value: text
  points: int
  created_at

-- Calculo: SUM(points) dos rules que matcham = fit_score do lead
-- Exibir badge na tela de execucao: score alto (verde), medio (amarelo), baixo (cinza)
```

---

## SPEC-SE-007: Meetime IA (Resumo de Ligacoes)

### Descricao
IA resume as ligacoes dos SDRs, dando visibilidade ao gestor sobre o discurso comercial.

### Referencia Meetime
- "A Meetime IA resume as ligacoes dos SDRs, dando ao gestor visibilidade sobre o discurso comercial e garantindo o registro das conversas."

### Proposta DeskcommCRM
Ja temos o agente IA (v10, 22/27 capacidades). Adicionar:
1. Transcricao de audio da ligacao (Groq Whisper, ja usado pra WhatsApp)
2. Resumo via LLM (via LiteLLM) com: pontos discutidos, objecoes, proximos passos, sentimento
3. Salvar na timeline como activity type `call_summary`

---

## SPEC-SE-008: Cadencia Automatica de Email e WhatsApp

### Descricao
Cadencias que disparam emails e WhatsApps automaticamente sem acao do SDR. Cada step de email ou WhatsApp com `is_automatic = true` dispara pelo worker. Leads que engajam sao direcionados para cadencia mista com ligacoes.

**NOTA: esta spec agora e parte do MVP (nao mais "fase 3").** O disparo automatico e requisito fundamental.

### Referencia Meetime
- Aba "E-mail Automatico" separada de "Padrao" na lista de cadencias
- "Direcione automaticamente so quem engajou nos e-mails (abriu, clicou ou respondeu) para uma cadencia com ligacoes"

### Referencia HubSpot
- "Automacao de vendas: divulgacao automatizada de multiplos canais que se adapta com base em engajamento de prospects"
- Sequencias personalizadas com agendamento otimo

### Regras de disparo automatico

**Email automatico:**
1. Worker roda a cada 5 min via cron (Supabase pg_cron ou Edge Function scheduled)
2. Busca `cadence_activities` com `is_automatic = true AND status = 'pending' AND scheduled_for <= NOW()`
3. Para cada atividade: carrega template, substitui variaveis do lead, envia via Resend (lib/email/roteador.ts)
4. Se sucesso: status = 'done', executed_at = NOW()
5. Se falha: status = 'failed', failure_reason, retry_count++. Retentar ate 3x com backoff (5min, 15min, 1h)
6. Rate limiting: respeitar 200/h/org (ja existe no roteador)

**WhatsApp automatico:**
1. Mesmo worker, mesmo fluxo
2. Envia via WAHA (lib/waha/) usando template salvo no step
3. Janela de horario: so dispara entre 8h-20h BRT (fora disso, reagenda para 8h do proximo dia util)
4. Se lead nao tem WhatsApp valido, marcar como 'failed' com reason 'no_whatsapp'
5. Rate limiting: respeitar limites da Evolution API/WAHA

**Regras compartilhadas:**
1. Cadencia com `is_automatic = true` tem TODOS os steps automaticos (so email/whatsapp)
2. Cadencia mista (padrao) pode ter steps individuais automaticos ou manuais
3. Se lead responder ao WhatsApp ou email, gatilho configuravel:
   - Pausar cadencia automatica
   - Enrollar lead em cadencia mista (padrao) com ligacao
   - Notificar SDR
4. Deduplicacao: nunca enviar a mesma mensagem 2x para o mesmo lead (check por enrollment_id + step_id)

### Tracking de engajamento (fase 2)
- Pixel de abertura de email (1x1 imagem transparente)
- Link redirect para tracking de cliques
- Webhook de resposta (email reply-to tracking, WhatsApp message received)
- Se lead engajar: acionar gatilho configurado acima

---

## SPEC-SE-009: Outros Recursos

### Campos obrigatorios para ganho
- Antes de marcar lead como "Ganho", SDR deve preencher campos definidos pela org
- Ex: cargo do decisor, tamanho da empresa, orcamento estimado
- Config em `organizations.settings.required_fields_for_win`

### Registro de reuniao
- Ao ganhar lead, SDR registra reuniao com data/hora
- Cria evento na Google Calendar / Outlook do closer (Sales Rep)
- Ja existe `lib/agenda/` que pode ser reaproveitado

### SLA de resposta inbound
- Timer visivel: quanto tempo desde que o lead inbound entrou
- Alerta quando SLA esta proximo de estourar
- Metrica: tempo medio de primeiro contato inbound

### Power Dialer
- Aba separada na tela de execucao
- Lista de telefones para ligar em sequencia
- Discagem automatica: ao encerrar uma, ja disca a proxima
- Requer VoIP (fase 2)

---

---

## SPEC-SE-010: Enriquecimento de Dados de Leads (Waterfall)

### Descricao
Modulo de enriquecimento que consulta multiplas fontes em cascata para completar dados do lead: telefone celular, email corporativo, cargo, empresa, LinkedIn, numero de funcionarios, faturamento.

### Pesquisa de mercado (16/12/2026)

| Plataforma | Preco mensal | Free tier | API REST | Dados BR | Telefone | Email |
|---|---|---|---|---|---|---|
| **Econodata** | Sob consulta | Nao | Sim (REST) | Alto (26M+ empresas) | Profissional | Sim |
| **Apollo.io** | $49-119/user | 900 cred/ano | Sim | Medio (global) | Sim (8 cred) | Sim |
| **Hunter.io** | $49-299 | 50 cred/mes | Sim (todos planos) | Baixo (email only) | Nao | Sim |
| **Lusha** | $37-300/user | 5 cred/mes | Sim (Pro+) | Medio | Sim (5-8 cred) | Sim |
| **Snov.io** | $39+ | Limitado | Sim | Baixo | Nao | Sim |
| **Clay** | $185-495+ | 100 cred/mes | Sim | Via providers | Via providers | Via providers |
| **Kaspr** | ~EUR 45-79 | 5+5/mes | Nao (sem API) | Medio | Sim | Sim |
| **Clearbit/Breeze** | ~$45/100 cred | Nao (requer HubSpot) | Legado | Medio | Nao | Sim |
| **LinkedIn Sales Nav** | $120-160/user | Nao | Nao (proibido) | Alto (perfis) | Nao exporta | Nao exporta |
| **Speedio** | ~R$1.149/mes | Nao | Nao confirmado | Alto (CNPJ) | Sim | Sim |

**Descartados:** Kaspr (sem API), Clearbit (preso ao HubSpot), LinkedIn Sales Nav (nao exporta dados).

### Arquitetura: Waterfall proprio

```
Lead entra no CRM (nome + empresa ou CNPJ)
         |
    1. Econodata API (CNPJ, dados empresa, contatos profissionais, porte, segmento)
         |
    2. Apollo API (email corporativo, telefone, cargo, LinkedIn URL)
         |
    3. Hunter API (verificacao de email, emails do dominio)
         |
    4. Lusha API (telefone celular direto, quando Apollo falha)
         |
    Lead enriquecido (todos os campos preenchidos)
```

Regra da cascata: se a fonte N retorna o dado, pula a fonte N+1 para aquele campo. So avanca para a proxima se o campo ainda esta vazio.

### Modelo de dados

```
enrichment_providers
  id: uuid PK
  organization_id: uuid FK
  provider: enum('econodata', 'apollo', 'hunter', 'lusha', 'snov', 'custom')
  api_key: text (encrypted)
  priority: int (ordem na cascata)
  is_active: boolean
  config: jsonb (campos extras do provider)
  created_at, updated_at

enrichment_logs
  id: uuid PK
  lead_id: uuid FK
  contact_id: uuid FK nullable
  provider: text
  request_at: timestamp
  response_status: enum('success', 'not_found', 'error', 'rate_limited')
  fields_enriched: text[] (quais campos foram preenchidos)
  credits_used: int
  raw_response: jsonb (resposta completa, para debug)
```

### Pontos de integracao no DeskcommCRM

1. **Auto-enriquecer ao cadastrar lead:** webhook/trigger que dispara waterfall quando um lead novo e criado (config on/off por org)
2. **Botao "Enriquecer" no card do lead:** enriquecimento sob demanda, mostra loading e resultado
3. **Bulk enrichment:** selecionar N leads na lista e clicar "Enriquecer selecionados" (fila async)
4. **Painel de config:** tela em /app/settings/enrichment para configurar providers, API keys, ordem da cascata

### Campos enriquecidos (mapeamento)

| Campo do lead/contato | Econodata | Apollo | Hunter | Lusha |
|---|---|---|---|---|
| email | empresa.contatos | contact.email | domain.emails | contact.email |
| telefone | empresa.telefone | contact.phone | - | contact.phone |
| cargo | - | contact.title | - | contact.title |
| linkedin_url | - | contact.linkedin | - | contact.linkedin |
| empresa.cnpj | empresa.cnpj | - | - | - |
| empresa.porte | empresa.porte | - | - | - |
| empresa.segmento | empresa.atividade | company.industry | - | - |
| empresa.funcionarios | empresa.funcionarios | company.employees | - | - |
| empresa.faturamento | empresa.faturamento | company.revenue | - | - |
| empresa.site | empresa.site | company.website | domain | - |

### MVP recomendado
1. Comecar com Apollo.io Free (900 cred/ano) + Hunter.io Free (50 cred/mes)
2. Solicitar proposta da Econodata para dados BR
3. Lusha so se volume justificar (creditos de telefone sao caros)

---

## SPEC-SE-011: Agentes de Voz IA para Cold Calling

### Descricao
Integracao com agentes de voz IA que fazem ligacoes frias automaticamente, seguindo roteiro de qualificacao, e reportam resultado ao CRM.

### Pesquisa de mercado (16/12/2026)

| Plataforma | Preco/min (USD) | PT-BR | Outbound batch | Open Source | Latencia |
|---|---|---|---|---|---|
| **ElevenLabs** | ~$0.08-0.12 + Twilio | Nativo, alta qualidade | Sim (CSV+Twilio) | Nao | ~75-280ms |
| **Retell AI** | ~$0.07-0.31 | Listado (pt-BR) | Batch dialer nativo | Nao | ~800ms |
| **Vapi.ai** | ~$0.08-0.13 | Via providers | Sim (Twilio/Vonage) | Nao | ~500-800ms |
| **Bland.ai** | ~$0.11-0.14 | Multi-idioma | Batch nativo | Nao | ~500ms |
| **LiveKit Agents** | Self-hosted | Via providers | Sim (SIP API) | Sim (Apache 2.0) | ~200-500ms |
| **Vocode** | Self-hosted | Via providers | Sim (telephony) | Sim (MIT) | Variavel |

**Descartados:** Air.ai (morto, acordo FTC mar/2026), Synthflow (~$30k/ano).

### Arquitetura de integracao

```
DeskcommCRM (cadencia aciona passo "ligacao_ia")
         |
    API interna (POST /api/v1/voice-agent/call)
         |
    Voice Agent (Retell AI ou LiveKit self-hosted)
         |
    SIP/Twilio (telefonia BR, numero local)
         |
    Ligacao para o lead (roteiro de qualificacao BANT/SPIN)
         |
    Webhook resultado (duracao, qualificado sim/nao, transcricao, agendamento)
         |
    DeskcommCRM: atualiza timeline + avanca cadencia
```

### Modelo de dados

```
voice_agent_calls
  id: uuid PK
  organization_id: uuid FK
  lead_id: uuid FK
  contact_id: uuid FK nullable
  enrollment_id: uuid FK nullable (se parte de cadencia)
  provider: enum('retell', 'elevenlabs', 'livekit', 'manual')
  agent_id: text (ID do agente no provider)
  phone_from: text
  phone_to: text
  status: enum('queued', 'ringing', 'in_progress', 'completed', 'failed', 'no_answer', 'busy')
  duration_seconds: int nullable
  qualification: enum('qualified', 'not_qualified', 'callback', 'no_answer', 'busy') nullable
  transcript: text nullable
  summary: text nullable (resumo IA da conversa)
  meeting_scheduled: boolean default false
  meeting_at: timestamp nullable
  recording_url: text nullable
  cost_cents: int nullable
  created_at, completed_at

voice_agent_scripts
  id: uuid PK
  organization_id: uuid FK
  name: text
  methodology: enum('bant', 'spin', 'custom')
  opening: text (fala de abertura)
  questions: jsonb[] (perguntas de qualificacao em ordem)
  objection_handlers: jsonb (mapa objecao->resposta)
  closing_qualified: text (fala de fechamento quando qualificado)
  closing_not_qualified: text (fala de agradecimento)
  voice_id: text nullable (voz especifica do provider)
  language: text default 'pt-BR'
  created_at, updated_at
```

### Plano de implementacao

**Fase A - MVP SaaS (1-2 semanas):**
- Integrar Retell AI via API REST
- Batch dialer nativo (upload de lista do DeskcommCRM)
- Webhook de resultado atualiza timeline + avanca cadencia
- Custo: ~$0.10-0.15/min. 100 ligacoes/dia de 3 min = ~$600-900/mes

**Fase B - Self-hosted (2-3 meses):**
- LiveKit Agents na VPS (Apache 2.0)
- SIP trunk (Twilio/Telnyx) + LLM via LiteLLM + TTS ElevenLabs API
- Custo: ~$0.06-0.08/min. 100 ligacoes/dia de 3 min = ~$360-480/mes (40% mais barato)

### Conformidade legal no Brasil

1. **LGPD:** consentimento explicito no inicio da ligacao. Voz sintetica pode ser dado sensivel (Art. 5 e 11)
2. **Anatel:** Resolucao 777/2025 exige autenticacao de chamada para >500 chamadas/mes. Prefixo 0303 pode ser exigido
3. **Horario:** janela 8h-21h
4. **"Nao Me Perturbe":** consultar lista antes de ligar
5. **PL 2.338/2023 (Marco Legal da IA):** ainda na Camara em dez/2026
6. **Recomendacao:** consultar advogado antes de lancar em escala

---

---

## SPEC-SE-012: Ideias HubSpot - Vendas Guiadas por IA

### Descricao
Funcionalidades inspiradas no HubSpot Sales Hub que agregam valor ao DeskcommCRM, focando em IA para guiar o SDR e priorizar acoes.

### 12.1 - Acoes Guiadas por IA (Guided Selling)

**Referencia HubSpot:** "Oriente os vendedores em um espaco de trabalho que destaca leads, negocios, tarefas e as melhores acoes seguintes, com filas inteligentes e resumos diarios de acoes."

**Proposta DeskcommCRM:**
- Na tela de execucao (/app/prospecting), adicionar secao "Recomendado pela IA" no topo
- IA analisa: historico do lead, fit score, ultimo contato, canal preferido, horario de resposta
- Sugere: "Ligar para Joao agora (abriu email 2x ontem)" ou "Enviar WhatsApp para Maria (melhor horario: 10h)"
- Implementacao: query com regras + LLM via LiteLLM para gerar texto da recomendacao
- Fila inteligente: ordena atividades pendentes por probabilidade de sucesso (nao so por data)

### 12.2 - Pontuacao de Negocio (Deal Scoring)

**Referencia HubSpot:** "Use IA para pontuar, classificar e priorizar automaticamente quais negocios tem mais chance de fechar."

**Proposta DeskcommCRM:**
- Ja existe score de lead (fit_score, SE-006). Adicionar **deal score** no pipeline:
  - Baseado em: numero de touchpoints, tempo no estagio, engajamento (emails abertos, WhatsApp respondido), fit score do lead, historico de conversao de leads similares
  - Score 0-100 calculado por formula + ajuste de IA
  - Badge colorido no card do deal no Kanban: verde (>70), amarelo (40-70), vermelho (<40)
  - Ordenacao por score na lista de deals

```
deal_scores
  id: uuid PK
  deal_id: uuid FK
  score: int (0-100)
  factors: jsonb (ex: {"touchpoints": 25, "engagement": 30, "fit": 20, "time_in_stage": -15})
  calculated_at: timestamp
  model_version: text (versao do algoritmo)
```

### 12.3 - Previsao de Pipeline (Forecast)

**Referencia HubSpot:** "Obtenha uma visao integral do seu pipeline com projecoes alimentadas por IA."

**Proposta DeskcommCRM:**
- Dashboard de previsao em /app/prospecting/forecast
- Calcula: receita prevista = SUM(deal.value * deal_score/100) por mes
- Grafico: previsao vs meta vs realizado
- Breakdown por SDR, cadencia, tipo de lead (inbound/outbound)
- Alerta: "Pipeline atual cobre 65% da meta. Necessario +12 leads outbound para atingir."
- Implementacao: query agregada sobre deals + cadence_enrollments + metas (sdr_goals)

### 12.4 - Resumo Diario de Acoes (Daily Digest)

**Referencia HubSpot:** "Resumos diarios de acoes" no espaco de trabalho do vendedor.

**Proposta DeskcommCRM:**
- Todo dia as 7h55 BRT (antes do expediente), IA gera resumo para cada SDR:
  - "Voce tem 12 atividades hoje (5 ligacoes, 4 emails automaticos ja agendados, 3 social points)"
  - "3 leads responderam ontem e aguardam sua acao"
  - "Lead prioritario: Maria Silva (score 92, abriu 3 emails, respondeu WhatsApp)"
  - "Meta do mes: 18/25 oportunidades (72%). Ritmo: no caminho."
- Envio via: notificacao no app + opcional WhatsApp do SDR
- Implementacao: Edge Function scheduled (Supabase) + LLM para gerar texto natural

### 12.5 - Automacao Adaptativa por Engajamento

**Referencia HubSpot:** "Divulgacao automatizada de multiplos canais que se adapta com base em engajamento de prospects."

**Proposta DeskcommCRM (fase futura):**
- Se lead abre email mas nao responde: intensificar email (encurtar intervalo)
- Se lead responde WhatsApp rapido: priorizar canal WhatsApp nos proximos steps
- Se lead nao atende ligacao 2x: substituir por WhatsApp ou email
- Implementacao: regras configuradas por cadencia + motor de decisao simples
- Nao e ML complexo: tabela de regras "se X entao Y" editavel pelo gestor

---

## Resumo de prioridades (atualizado com automacao + HubSpot)

| Fase | Specs | Esforco | Tempo |
|---|---|---|---|
| **MVP (4-5 sem)** | SE-001 (cadencias), SE-002 (templates), SE-003 (tela execucao), SE-008 (email+WhatsApp auto) | Alto | 4-5 semanas |
| **Fase 2 (2-3 sem)** | SE-005 (dashboard), SE-006 (fit score), SE-009 (campos obrig.), SE-012.4 (daily digest) | Medio | 2-3 semanas |
| **Fase 3 (2-3 sem)** | SE-004 (VoIP Twilio), SE-007 (IA resumo ligacoes), SE-012.1 (acoes guiadas IA) | Alto | 2-3 semanas |
| **Fase 4 (1-2 sem)** | SE-010 (enriquecimento waterfall: Apollo Free + Hunter Free) | Medio | 1-2 semanas |
| **Fase 5 (2-3 sem)** | SE-011 (voice AI: Retell MVP, depois LiveKit self-hosted) | Alto | 2-3 semanas |
| **Fase 6 (2-3 sem)** | SE-012.2 (deal scoring), SE-012.3 (forecast), SE-012.5 (automacao adaptativa) | Medio | 2-3 semanas |
| **Fase 7 (futuro)** | Power Dialer, LinkedIn auto, Instagram DM, Econodata API, Prospecting Agent full | Alto | - |
