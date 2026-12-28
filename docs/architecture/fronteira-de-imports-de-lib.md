# Fronteira de imports entre as pastas de `lib/`

Como quem contribui ou revisa decide se um import novo cruza uma fronteira: uma pasta de
primeiro nível de `lib/` não importa de dentro de um módulo opcional. A regra nasce da spec 30
(`docs/specs/30-spec-prospeccao-importar-planilha.md`, linha 85: «a prospecção é núcleo; o
núcleo não deve importar de dentro de um módulo») e passa a ser vigiada por
`tests/unit/fronteira-de-imports-de-lib.test.ts`.

## As três coisas que `lib/` tem, pelo nome da pasta

| classificação | como se reconhece | exemplos |
|---|---|---|
| **pasta de módulo opcional** | o nome é o de um item de `MODULOS_OPCIONAIS` (`lib/instalacao/modulos.ts`), com `_` trocado por `-` | `propostas`, `cobranca`, `hotelaria`, `crm-b2b`, `cold-call`, `revisao-por-km` |
| **pasta de núcleo** | qualquer outra pasta de primeiro nível de `lib/` | `agenda`, `agent-engine`, `leads`, `conversas`, `schemas` |
| **arquivo solto na raiz de `lib/`** | não é pasta | `lib/logger.ts`, `lib/money.ts` (fora desta regra) |

Na `main` medida em 17/12/2026 (`013ff7f576`) há **14** pastas de módulo opcional reconhecidas
pelo nome (`agencias`, `amigo`, `avisos`, `cadencias`, `cobranca`, `cold-call`, `crm-b2b`,
`feegow`, `financeiro`, `hotelaria`, `loja-integrada`, `ouvidoria`, `propostas`,
`revisao-por-km`), entre 122 pastas de primeiro nível de `lib/`.

## Direção permitida

| origem do import | pode importar de |
|---|---|
| pasta de núcleo | outra pasta de núcleo — **não** de pasta de módulo opcional, salvo as exceções abaixo |
| pasta de módulo opcional | qualquer pasta de núcleo, e o próprio módulo |
| pasta de módulo opcional | outro módulo opcional: **não é vigiado nesta fatia** (hoje há 1: `crm-b2b` → `cobranca`) |

O motivo da direção: o módulo opcional pode estar desligado na instalação ou, nos módulos de
tabela (ADR-0002), nem instalado. O núcleo que importa de dentro dele passa a depender de código
que pode não estar lá; o caminho contrário é o módulo dependendo do que sempre existe.

A regra não olha `import type` (não cruza fronteira em execução), nem import dinâmico com
especificador não literal, nem `app/`, `components/`, `hooks/` e `workers/` — só arquivos de
valor de `lib/**` (sem testes, `.d.ts`, `__tests__` e `__mocks__`), com o parser do TypeScript do
repositório.

## Exceções vigiadas (baseline de 17/12/2026)

O teste reprova quando aparece uma relação **arquivo do núcleo → pasta de módulo opcional** que
não esteja nesta lista, e também quando uma linha da lista some de `lib/`. É catraca: só encolhe.
A exceção é por arquivo × pasta do módulo; endurecer para arquivo × especificador é ampliação
futura. Medido: **37 arquivos, 39 relações arquivo × pasta, 11 pastas de módulo** (57 imports de
valor no total).

### Utilitário que mora na pasta do módulo — exceção declarada

Estes são os casos que a issue nomeia (`propostas/data-no-fuso.ts`, `propostas/moeda.ts`). Não
são licença para novos: o lugar próprio deles é o núcleo (`lib/tempo`, `lib/money` já existe) e
mover/reexportar fica para a limpeza do passivo, fora desta fatia.

| arquivo | pasta | motivo |
|---|---|---|
| `lib/agent-engine/agent/feriado-nacional.ts` | `propostas` | utilitário de data no fuso (`data-no-fuso`) |
| `lib/agent-engine/agent/org-memory.ts` | `propostas` | utilitário de data no fuso (`data-no-fuso`) |
| `lib/assistente-gerencial/catalogo/cadastro-comercial.ts` | `crm-b2b` | normalizador puro de CNPJ usado para confrontar o cadastro comercial |
| `lib/assistente-gerencial/catalogo/configuracao-de-ia.ts` | `propostas` | data no fuso da organização para validar a vigência das memórias |
| `lib/automation/resumo-para-a-equipe.ts` | `propostas` | utilitário de moeda (`formatarMoeda`, `propostas/moeda`) |
| `lib/contacts/diagnostico-do-contato.ts` | `crm-b2b` | normalizador puro de CNPJ (`crm-b2b/normalize`) |
| `lib/conversoes/historico.ts` | `propostas` | utilitário de data no fuso (`data-no-fuso`) |
| `lib/inbox/painel-de-atendimento.ts` | `propostas` | utilitário de data no fuso (`data-no-fuso`) |
| `lib/leads/previsao.ts` | `propostas` | utilitário de data no fuso (`data-no-fuso`) |
| `lib/mcp/tools/evolucao.ts` | `propostas` | utilitário de data no fuso (`data-no-fuso`) |
| `lib/prospecting/exportar.ts` | `propostas` | utilitário de data no fuso (`data-no-fuso`) |

### Gancho de extensão declarado no núcleo

O núcleo conhece o contrato/porta do módulo para chamá-lo quando o módulo está ligado.

| arquivo | pasta | motivo |
|---|---|---|
| `lib/assistente-gerencial/catalogo/agenda-clinica.ts` | `amigo` | valida permissões da conexão e horários pelo contrato nativo da agenda |
| `lib/assistente-gerencial/catalogo/agenda-clinica.ts` | `feegow` | consulta horários pela conexão habilitada da organização |
| `lib/assistente-gerencial/catalogo/alteracao-amigo.ts` | `amigo` | usa o serviço e o diário de operações do módulo para evitar repetição |
| `lib/assistente-gerencial/catalogo/leituras-da-clinica.ts` | `amigo` | reutiliza os esquemas de resposta e o serviço da clínica conectada |
| `lib/assistente-gerencial/catalogo/leituras-da-clinica.ts` | `feegow` | valida a seleção e o horário local da clínica conectada |
| `lib/assistente-gerencial/catalogo/modelo-da-proposta.ts` | `propostas` | resolve o modelo ativo da empresa e as variáveis do documento antes de preparar o rascunho |
| `lib/assistente-gerencial/catalogo/modulos-do-operador.ts` | `hotelaria` | verifica a ativação e valida a oferta de quarto com o esquema de Hotelaria |
| `lib/assistente-gerencial/catalogo/paciente-da-clinica.ts` | `amigo` | consulta o vínculo do paciente pelo serviço da clínica conectada |
| `lib/assistente-gerencial/catalogo/reserva-clinica.ts` | `amigo` | revalida o horário e registra a reserva no serviço da conexão |
| `lib/assistente-gerencial/catalogo/reserva-clinica.ts` | `feegow` | revalida o horário e registra a reserva no serviço da conexão |
| `lib/agenda/consulta.ts` | `amigo` | a consulta reconhece o provedor externo (`amigo/agenda`) ao escolher o caminho da agenda |
| `lib/agent-engine/agent/estadia-do-contato.ts` | `hotelaria` | o turno lê a estadia vigente (`hotelaria/contexto-do-motor`) como contexto do contato |
| `lib/auth/provision.ts` | `cobranca` | o provisionamento atribui indicação e lê a intenção do cadastro (`cobranca/indicacao`, `cobranca/contratacao`) |
| `lib/automation/desenho-da-regra.ts` | `hotelaria` | o desenho da regra oferece o gatilho de estadia (`hotelaria/gatilhos`) |
| `lib/automation/engine.ts` | `hotelaria` | o motor resolve a reserva de hotelaria ao disparar gatilho de estadia (`reservaDoContexto`) |
| `lib/automation/itens-do-negocio.ts` | `financeiro` | o envelope do item publica o vínculo `comanda_no_ganho` (`financeiro/comanda-do-ganho`) |
| `lib/channels/conexao-um-clique.ts` | `cobranca` | a conexão de canal confere o limite de canais do plano (`cobranca/limites`) |
| `lib/channels/connect-waha.ts` | `cobranca` | a conexão de canal confere o limite de canais do plano (`cobranca/limites`) |
| `lib/channels/meta/gravar-canal-oficial.ts` | `cobranca` | a gravação do canal oficial confere o limite de canais do plano (`cobranca/limites`) |
| `lib/channels/social/store.ts` | `cobranca` | o canal social confere o limite de canais do plano (`cobranca/limites`) |
| `lib/conversas/exporta-pdf.ts` | `propostas` | o PDF de conversa usa a marca da organização para PDF (`propostas/marca-da-organizacao-para-pdf`) |
| `lib/conversoes/leitura-da-atribuicao.ts` | `cadencias` | a leitura respeita a guarda de contato restringido (`cadencias/guarda-do-contato`) |
| `lib/conversoes/valor-da-conversa.ts` | `propostas` | monta a transcrição com o mesmo helper do módulo (`propostas/preencher-com-conversa`) |
| `lib/followup/atendimento.ts` | `revisao-por-km` | ao fim do fluxo, arma a próxima revisão (`revisao-por-km/pelo-fluxo`) |
| `lib/leads/encerramento.ts` | `financeiro` | o fecho do negócio move a recorrência (`financeiro/recorrencia-do-fecho`) |
| `lib/lgpd/export-collector.ts` | `hotelaria` | a exportação LGPD inclui a amostra de hotelaria do titular (`hotelaria/amostra-do-titular`, `hotelaria/mapeamento`) |
| `lib/modulos/desvios-da-entrada.ts` | `ouvidoria` | o roteador de desvios da entrada chama a porta de ouvidoria (`ouvidoria/whatsapp`) |
| `lib/schemas/cobranca-plano.ts` | `cobranca` | o schema de plano usa o vocabulário de assinatura (`cobranca/vocabulario`) |
| `lib/schemas/cobranca-indicacao-repasse.ts` | `cobranca` | o schema do repasse usa a competência, o dia do pagamento e o vocabulário monetário da cobrança (`cobranca/indicacao`, `cobranca/pagamento-manual`, `cobranca/vocabulario`) |
| `lib/schemas/tenant-creation.ts` | `agencias` | o schema de criação de empresa valida a configuração de agência (`agencias/configuracao`) |
| `lib/schemas/webhooks.ts` | `hotelaria` | o schema de webhooks aceita os gatilhos de hotelaria (`hotelaria/gatilhos`) |
| `lib/tenants/exclusao.ts` | `cobranca` | a exclusão da empresa sincroniza o estado da assinatura (`cobranca/sincronizar`) |

### Assistente do CRM e operações da empresa

O assistente é opcional e depende do módulo `studio`. As chamadas abaixo usam contratos
dos recursos da instalação. Importar um validador não habilita a operação. O assistente
confere o acesso à tela e as permissões de quem pediu a ação.

| Arquivo | Módulo | Motivo |
|---|---|---|
| `lib/assistente-gerencial/empresa/alertas-e-modelos.ts` | `propostas` | valida o modelo de proposta e prepara suas seções no formato aceito pela gravação nativa |
| `lib/assistente-gerencial/empresa/cadencia.ts` | `cadencias` | valida a edição de uma cadência com o mesmo esquema da tela |
| `lib/assistente-gerencial/empresa/lojas.ts` | `loja-integrada` | usa o identificador oficial da conexão na consulta das lojas disponíveis para a pessoa |
| `lib/assistente-gerencial/empresa/lojas.ts` | `yampi` | consulta a situação da conexão pelo identificador nativo depois de validar a tela da loja |
| `lib/assistente-gerencial/empresa/lotes.ts` | `crm-b2b` | normaliza o CNPJ na prévia da importação para comparar empresas antes de gravar |
| `lib/assistente-gerencial/empresa/operacoes.ts` | `crm-b2b` | normaliza o nome de pessoa com o critério do cadastro empresarial |
| `lib/assistente-gerencial/empresa/operacoes.ts` | `propostas` | calcula o identificador do modelo com a regra da empresa antes da revisão |
| `lib/assistente-gerencial/empresa/paineis.ts` | `cobranca` | relê o painel de assinatura da empresa após conferir o papel de administrador e o módulo |
| `lib/assistente-gerencial/empresa/pessoas.ts` | `crm-b2b` | usa o normalizador do cadastro empresarial ao procurar pessoas |
| `lib/assistente-gerencial/empresa/versao-de-proposta.ts` | `propostas` | valida as seções e o conteúdo da nova versão pelo contrato do editor de modelos |

### Registro de handlers do event-log

O `event-log` é o ponto de extensão que registra o handler de cada módulo; cada handler
continua morando na pasta do módulo.

| arquivo | pasta | motivo |
|---|---|---|
| `lib/event-log/register-handlers.ts` | `cobranca` | registra `cobranca/sinal.handler` |
| `lib/event-log/register-handlers.ts` | `financeiro` | registra `financeiro/comanda-do-ganho.handler` |
| `lib/event-log/register-handlers.ts` | `propostas` | registra `propostas/aviso-no-whatsapp.handler` |

### Ferramentas MCP do próprio módulo

As tools moram em `lib/mcp/tools/` por causa do catálogo único de ferramentas; o arquivo de cada
módulo importa o contrato/serviço do módulo que expõe.

| arquivo | pasta | motivo |
|---|---|---|
| `lib/mcp/tools/agendamento.ts` | `amigo` | tool do módulo Amigo (`amigo/agenda`) |
| `lib/mcp/tools/amigo.ts` | `amigo` | tool do módulo Amigo (`amigo/contracts`, `amigo/access`, `amigo/service`) |
| `lib/mcp/tools/catalogo/feegow.ts` | `feegow` | tool do catálogo Feegow (`feegow/permissoes`) |
| `lib/mcp/tools/feegow.ts` | `feegow` | tool do módulo Feegow (`feegow/permissoes`, `agendar`, `cliente`, `conexao`) |
| `lib/mcp/tools/hotelaria.ts` | `hotelaria` | tool do módulo Hotelaria (`hotelaria/adaptadores`, `modulo`, `propriedade`) |
| `lib/mcp/tools/propostas.ts` | `propostas` | tool do módulo Propostas (serviço, modelos, itens e helpers do módulo) |

## O que fica declarado fora desta fatia

- **Limpeza dos 37 arquivos / 39 relações**: nada em `lib/` é movido ou corrigido aqui. O baseline
  congela o passivo para que a cerca só reprove o que piorar.
- **Módulos cujo código mora em pasta com outro nome**: `banco_externo` → `lib/external-db`
  (importado pelo núcleo e fora do baseline hoje), `fluxos_atendimento`, `mcp_por_agente`,
  `login_codex` etc. não entram nesta fatia; mapear aliases de pasta é decisão do mantenedor.
- **Módulo → módulo**: 1 relação hoje (`lib/crm-b2b` → `cobranca`); não vigiada aqui.
- **Outros consumidores**: `app/`, `components/`, `hooks/` e `workers/` não são varridos.
- **Escopo do congelamento**: arquivo × pasta do módulo. Um caminho novo dentro da mesma pasta,
  no mesmo arquivo já exceptuado, não é acusado até a ampliação para arquivo × especificador.
- **Import dinâmico não literal** (`import(nome)`): o parser não conhece o alvo.

## Como conferir

```bash
npx vitest run tests/unit/fronteira-de-imports-de-lib.test.ts
```

(O teste só lê `lib/` com o parser do TypeScript: não usa banco, env nem Docker. Ele entra no
projeto `cercas` do `vitest.config.ts`, e no CI roda no passo de cercas do `verify`. Quando
reprova, a mensagem diz qual relação cruzou ou sobrou e onde mexer.)

Para declarar uma exceção nova (decisão explícita, nunca atalho): acrescente a linha em
`EXCECOES` do teste **e** a linha com motivo nesta tabela, no mesmo PR. Ao limpar um arquivo,
apague as duas — o teste falha com "exceção sobrando" se a linha ficar.
