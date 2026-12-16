# Módulo Hotelaria — desenho

*03/12/2026. Pedido do dono no chat; decisão de forma no doc de decisão 450 (✅ AUTO, férias).*

## Intenção

Uma rede de hotéis, resorts ou pousadas usa o Deskcomm como central de atendimento 360°: o
sistema sabe **quem é hóspede, de qual hotel, em qual quarto, de quando a quando**, e conduz a
jornada inteira — reserva, véspera, chegada, estadia, saída, avaliação, retorno — sem ninguém
digitar a reserva duas vezes.

O dono quer isso **pronto como fundação**: tudo que depende do Deskcomm (receber, traduzir,
distribuir, IA, configuração, painel, sistema vivo) entregue agora, e a conexão direta com cada
PMS (Cloudbeds, HBook, Desbravador…) feita depois por **contribuidores que têm conta neles**,
encaixando um adaptador num contrato pronto, com teste de conformidade já no repositório.

Para o dia 1 há a **conexão universal**: webhook por hotel e API REST, com **tradutor de campos
configurável na tela**, para ligar qualquer PMS sem código (direto ou pelo n8n/Make da agência).
Motivo comercial: vídeo de férias para atrair agências que implementam para hotéis.

## Objetivos

1. Módulo instalável `hotelaria` (ADR-0002), desligado de fábrica, sem porta no menu quando desligado.
2. Cadastro de **propriedades** (hotéis da rede), cada uma com sua conexão.
3. **Contrato canônico** de reserva + **porta de adaptadores** + **kit de conformidade** + guia de contribuição.
4. **Adaptador universal**: webhook (segredo por propriedade) e API REST (Bearer), com tradutor
   (mapeamento de campos + mapeamento de status + formatos) editável na tela, com captura de amostra
   e pré-visualização.
5. Pipeline de ingestão: contato encontrado/criado, reserva gravada, idempotência, eventos fora de
   ordem ignorados, transições de status viram eventos.
6. Sistema vivo: negócio no funil por reserva, linha do tempo, gatilhos de automação (por status e
   por data relativa à estadia), satisfação no fim da estadia → avaliação pública ou caso na Central,
   avisos de falha, painel do dia.
7. IA: ferramenta de leitura das reservas do hóspede da conversa; ferramenta de disponibilidade
   (responde só quando o adaptador da propriedade a oferece); contexto da estadia no turno do agente.
8. Cartão "Hospedagem" na lateral da conversa.

## Não-objetivos

- Adaptador de fornecedor específico (Cloudbeds etc.) — é contribuição; o guia usa a Cloudbeds
  como exemplo documentado, sem código.
- Criar/alterar reserva NO PMS a partir do Deskcomm (escrita reversa). A porta prevê o método
  opcional, nenhum adaptador o implementa.
- Gestão hoteleira (governança de quartos, tarifas, faturamento): o Deskcomm não vira PMS.
- FNRH (ficha de hóspede do governo).

## Anti-objetivos (seria fracasso mesmo funcionando)

- Hóspede recebendo mensagem automática duplicada porque o PMS reenviou o mesmo evento.
- Reserva cancelada que "volta" a confirmada por evento atrasado.
- Mensagem automática saindo para hóspede com opt-out, fora da janela, ou sem passar pelo anti-ban.
- Agência configurando o webhook às cegas: erro de tradução que só aparece no banco.
- Instalação que não é hotel vendo qualquer tela, tabela ou ferramenta de hotelaria.

## Restrições (doutrinas que valem)

- ADR-0002: tabelas nascem em `fn_hotelaria_provisionar()`, que entra por migration (`-- manifest:`
  no `.sql`) + apêndice do `baseline.sql` + bloco de reaplicação; revoke de `public, anon`.
- RLS `tenant_isolation_<tabela>_all`; org resolvida do path token / Bearer / sessão, nunca do body.
- `status` é `text` + CHECK; dinheiro em `_cents` + `currency`.
- Trigger nunca faz HTTP; efeitos por `emit_event` → handlers.
- API: `ok()`/`fail()`, Zod em todo input, `Idempotency-Key`, segredo nunca em query string.
- LGPD: reservas no export e na redação do titular.
- Envio sempre pelo caminho existente das automações (janela, anti-ban, opt-out).
- Cron só audita quando houve efeito.

## Abordagens consideradas

| | Abordagem | Veredito |
|---|---|---|
| A | Conectar um PMS nacional direto (Desbravador/Omnibees) | Recusada: API fechada, nada testável |
| B | Cloudbeds direto + universal, feito por nós | Substituída pelo refinamento do dono |
| **C** | **Fundação + porta de adaptadores + conexão universal com tradutor; adaptadores de fornecedor por contribuidores** | **Escolhida** (doc 450, atualização de 03/12) |

Dentro de C, duas escolhas de forma:

- **Processar o webhook no próprio pedido (síncrono)** em vez de fila: a tradução + gravação são
  poucas consultas, e a agência recebe o erro de tradução **na resposta** (422 com o campo que
  faltou) — é o que torna o webhook configurável sem adivinhação. Os efeitos colaterais (mensagens,
  funil por automação, IA) seguem assíncronos via `event_log`.
- **Funil mantido pelo módulo** (um negócio por reserva, etapa por status, mapa de etapas
  configurável) em vez de "monte você as automações de mover etapa": o leigo clica "criar funil de
  hospedagem" e funciona; quem quiser mais usa as automações por cima.

## Modelo de dados (em `fn_hotelaria_provisionar`)

**`hotelaria_propriedades`** — um hotel da rede.
`id, organization_id, nome, fuso (default America/Sao_Paulo), horario_checkin time, horario_checkout
time, link_de_avaliacao text, channel_session_id uuid FK (número de WhatsApp que atende este hotel; nulo = escolher ao criar a jornada), adaptador text
(CHECK formato slug; o vocabulário vive no registro TS), credenciais_cifradas text (adaptadores que
precisam), path_token text unique (identificador da URL), segredo_cifrado text, mapeamento jsonb
(schema central Zod `lib/hotelaria/mapeamento.ts`), capturando_amostra bool, amostra jsonb,
amostra_em, funil_id uuid FK crm_pipelines set null, etapa_por_status jsonb (schema Zod), ativa bool,
ultimo_recebimento_em, falhas_seguidas int, ultimo_erro text, ultimo_erro_em, ultima_sincronizacao_em,
created_by, created_at, updated_at`.
A amostra só é guardada enquanto `capturando_amostra` está ligado e é apagada ao salvar o
mapeamento (minimiza dado pessoal em repouso).

**`hotelaria_reservas`**
`id, organization_id, propriedade_id FK cascade, external_id, contact_id FK contacts set null,
lead_id FK crm_leads set null, status CHECK (pendente|confirmada|hospedada|finalizada|cancelada|
nao_compareceu), chegada date, saida date (CHECK saida >= chegada), adultos, criancas, quarto,
tipo_de_quarto, valor_total_cents bigint, valor_em_aberto_cents bigint, currency char(3) default 'BRL', canal,
observacoes, versao_externa timestamptz, checkin_em, checkout_em, cancelada_em, created_at,
updated_at; unique (organization_id, propriedade_id, external_id)`.
Dados do hóspede **não** são duplicados: a fonte da verdade é `contacts` (DIRC: referenciar).

**`hotelaria_recebimentos`** — recibo de cada entrega (sem payload).
`id, organization_id, propriedade_id FK cascade, origem CHECK (webhook|api|sincronizacao|teste),
chave text (hash canônico da reserva traduzida), estado CHECK (processado|repetido|desatualizado|
recusado), erro text, external_id, reserva_id FK set null, recebido_em; unique (organization_id,
propriedade_id, chave)` para `processado`. Retenção curta pelo cron de retenção existente.

## O contrato

`lib/hotelaria/contrato.ts` — `ReservaCanonica` (Zod): `id_externo, status, chegada, saida,
hospede{nome, telefone?, email?}, quarto?, tipo_de_quarto?, adultos?, criancas?,
valor_total_cents?, valor_em_aberto_cents?, moeda?, canal?, observacoes?, atualizado_em?`.

`lib/hotelaria/adaptadores/porta.ts` — `AdaptadorDePms { id, nome, descricao, credenciais?: Zod,
receber?(ctx, entrega) → ReservaCanonica[] | {ignorar}, sincronizar?(ctx, desde) → AsyncIterable,
disponibilidade?(ctx, consulta) → OfertaDeQuarto[], testarConexao?(ctx) }`. Registro em
`lib/hotelaria/adaptadores/index.ts`. `ctx` traz credenciais decifradas, `fetch` com anti-SSRF e
relógio — o adaptador nunca toca no banco (doutrina de extensões nº 2).

`lib/hotelaria/adaptadores/conformidade.ts` — `descreverConformidade(adaptador, casos)`: suíte
Vitest que todo adaptador roda (saída valida no contrato, determinismo, recusa de entrega inválida
sem lançar, disponibilidade no formato, sincronização paginada termina).

## Tradutor (adaptador universal)

`lib/hotelaria/mapeamento.ts`: `{ campos: Partial<Record<CampoCanonico, {caminho, formato?}>>,
status: Record<string, StatusCanonico>, lista?: caminho (payload com várias reservas), fixos?: {moeda} }`.
Caminho = notação de ponto com índice (`guest.phones[0]`). Formatos: `texto | numero | data_iso |
data_br | dinheiro_decimal (→ cents) | telefone_br`. Mapeamento vazio = payload já no formato
canônico. `traduzir(payload, mapeamento)` é pura e devolve a reserva ou a lista de erros por campo.

## Fluxo de ingestão (`lib/hotelaria/ingestao.ts`)

1. Traduz (adaptador/mapeamento). Erro → recibo `recusado`, `falhas_seguidas++`, 422 com os erros.
2. Chave = hash da reserva canônica normalizada; já processada → recibo `repetido`, 200.
3. `atualizado_em` < `versao_externa` gravada → `desatualizado`, 200, nada muda.
4. Contato: helper compartilhado `encontrarOuCriarContato` (extraído do `contatoDoLead` de lead-ads,
   que passa a usá-lo) — telefone (variantes BR) → e-mail → cria com `source='hotelaria'`.
5. Upsert da reserva; calcula a transição.
6. Funil (se `funil_id`): cria/atualiza o negócio da reserva e move pela `etapa_por_status`.
7. Linha do tempo: `emitLeadActivity` com tipos novos (`hotelaria_reserva_recebida`,
   `hotelaria_status_mudou`, `hotelaria_datas_mudaram`).
8. `emit_event` por transição: `hotelaria.reserva_confirmada`, `hotelaria.checkin`,
   `hotelaria.checkout`, `hotelaria.reserva_cancelada`, `hotelaria.nao_compareceu`,
   `hotelaria.datas_alteradas` (entity_kind `contact`, payload com a reserva).
9. Sucesso zera `falhas_seguidas` e resolve o aviso aberto.

## Entradas

- `POST /api/v1/hotelaria/entrada/[token]` — webhook. Autentica por `x-deskcomm-signature`
  (HMAC-SHA256 do corpo, igual ao webhook de captação) **ou** `x-deskcomm-segredo` (comparação em
  tempo constante) — o segundo existe porque PMS como a Cloudbeds só sabem mandar cabeçalho fixo.
  Rate limit. Se a propriedade usa adaptador com `receber`, delega a ele; senão, tradutor.
- `POST /api/v1/hotelaria/reservas` — API (Bearer `tok_` ou sessão), corpo canônico +
  `propriedade_id` conferida contra a org do token; `Idempotency-Key`.
- `GET /api/v1/hotelaria/reservas` (cursor; filtros propriedade, status, período, contato).
- Cron `hotelaria-sincronizar` (a cada 10 min): propriedades cujo adaptador tem `sincronizar`.
  Hoje nenhum tem — a rodada vazia não audita.

## Sistema vivo

- **Gatilhos de automação** novos em `ENTIDADE_ESPERADA_POR_GATILHO`: os 6 eventos acima e
  `hotelaria.data_da_estadia` (config `{ancora: chegada|saida, dias: -30..30}`, cron diário no
  molde de `lead.date_field_due`, com `rule_id` no payload). Variáveis `{{reserva.*}}` (quarto,
  chegada, saida, hotel, link_de_avaliacao) no contexto do motor.
- **Satisfação**: ver a decisão 1 abaixo — ação `request_satisfaction` + gatilho `satisfaction.rated`
  no núcleo; o laço (avaliação pública / caso humano) são regras de automação.
- **Jornada pronta**: botão que cria, para a propriedade, as automações padrão (confirmação, D-1
  da chegada, boas-vindas no check-in, pesquisa no check-out, pedido de avaliação) — **criadas
  desligadas** para o operador revisar o texto e ligar. Funil pronto: cria "Hospedagem" (Reservado
  → Confirmado → Hospedado → Finalizado; ganho = Finalizado, perdido = Cancelado) e preenche o mapa.
- **Avisos na Central**: 3 falhas seguidas de recebimento; reserva confirmada sem telefone nem
  e-mail (ninguém consegue falar com o hóspede); satisfação baixa.
- **Painel do dia** `/app/hotelaria`: chegadas hoje, hospedados, saídas hoje, próximas 7 dias,
  reservas sem contato alcançável, média de satisfação por hotel (30 dias), estado das conexões.
- **Laço de retorno (inv. 7)**: nota baixa → caso humano; nota alta → avaliação pública; falha de
  tradução → aviso → mapeamento corrigido → `falhas_seguidas` zera e o aviso se resolve.

## IA

- `crm_hotelaria_reservas_do_hospede` (leitura; sempre o contato da conversa).
- `crm_hotelaria_disponibilidade` (leitura; se o adaptador não oferece, responde que não há
  consulta automática e orienta passar à recepção).
- Contexto do turno: "Hóspede do <hotel>, quarto 214, de 20/12 a 23/12 (hospedado)" quando houver
  reserva ativa ou próxima.
- Ambas com `modulo: "hotelaria"` (somem com o módulo desligado), selecionáveis por agente.

## Telas

- `/app/hotelaria` — painel do dia (porta no menu, `modulo: hotelaria`).
- `/app/hotelaria/hoteis` — lista e cadastro; detalhe com abas: Dados · Conexão (adaptador, URL,
  segredo exibido uma vez + girar, exemplo `curl`/n8n, últimos recebimentos) · Tradutor (capturar
  amostra → mapear → pré-visualizar → salvar) · Funil e jornada (botões prontos).
- Lateral da conversa: bloco "Hospedagem" (estadia atual/próxima, histórico, link para a reserva).
- Recursos opcionais, i18n (pt/en/es) e navegação conforme os registros existentes.

## Decisões do parecer do construtor (03/12, aplicadas pela autorização de férias)

Um revisor independente leu o desenho contra o código e achou cinco pontos. Decisões, todas pelo
caminho conservador e reversível:

1. **Satisfação no check-out.** Hoje a nota só nasce ao encerrar uma conversa
   (`pedirSatisfacaoAoEncerrar`, `lib/atendimento/satisfacao.ts:150`, chamada só de
   `app/api/v1/conversations/[id]/_handler.ts`), e nenhuma automação abre o pedido. Decisão:
   **ação de automação nova no núcleo, `request_satisfaction` ("pedir nota de 1 a 5")**, que abre o
   pedido na conversa do contato e manda a pergunta pelo mesmo caminho do encerramento; e **gatilho
   novo no núcleo, `satisfaction.rated`** (emitido após a gravação da nota, linha ~372). Os dois são
   genéricos (servem a clínica depois da consulta, por exemplo), com consumidor real aqui. Com isso
   o laço inteiro vira **regra de automação**: check-out → pedir nota; nota ≥ 4 → link de avaliação;
   nota ≤ 2 → `create_task`/`notify_team` (ações que já existem). O módulo não tem handler próprio
   de satisfação, e a nota mínima mora na condição da regra (a coluna `nota_minima` saiu).
   A média por hotel é **calculada**: nota do contato pedida entre o check-out e 7 dias depois.
2. **Número de WhatsApp por hotel.** `channel_session_id` na propriedade. A "jornada pronta" usa
   esse número; sem ele, a tela pede para escolher antes de criar. A conversa é ligada ao hotel
   pela reserva do contato (atual ou próxima), não pelo número.
3. **Liga/desliga por organização.** Além da instalação do módulo, **`organizations.settings.hotelaria.ativa`**
   (padrão `false`), no molde de `ouvidoria`. Gateia menu, ferramentas da IA, bloco da lateral,
   crons, handlers e rotas (404 quando desligado). Liga em Configurações › Recursos / tela do módulo,
   por admin. Assim, o cliente não-hotel de uma agência não vê nada.
4. **Evento fora de ordem / cancelada que "volta".** Com `atualizado_em`: vale o mais novo, sempre
   (inclusive reativar uma cancelada, que PMS reais fazem). **Sem `atualizado_em`:** os status só
   andam para frente (pendente → confirmada → hospedada → finalizada; cancelada e não-compareceu são
   finais); o retrocesso vira recibo `desatualizado` e a tela do tradutor avisa "mapeie a data de
   atualização para permitir reativação".
5. **Funil obrigatório e ganho/perdido.** A linha do tempo exige negócio (`emitLeadActivity` pede
   `leadId`). Decisão: **todo hotel tem funil** — ao cadastrar o primeiro hotel, o funil
   "Hospedagem" é criado (ou escolhe-se um existente). Finalizado = ganho, Cancelado/Não compareceu
   = perdido, porque é a verdade do negócio; a tela de funil lista as regras já existentes de
   `lead.won`/`lead.lost` **sem filtro de funil**, com aviso e link para filtrar, antes de ligar.

## O que fica para quem constrói

Nomes internos de arquivos, layout fino das telas (seguindo os componentes existentes), texto
final das mensagens da jornada pronta, e a ordem dos commits — desde que cada fase termine com
os testes dela verdes.
