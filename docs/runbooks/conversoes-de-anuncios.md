# Conversões de anúncios pelo CRM

O envio causal de **LeadSubmitted por clique CTWA recebido** da Feature A tem
[contrato, configuração, evidências e limites próprios](../features/feature-a-leadsubmitted-ctwa.md).
Ele não substitui Purchase nem o evento de etapa Meta chamado `LeadSubmitted` descrito abaixo.

## Operação

1. Em **Configurações → Conversões**, conecte a plataforma que trouxe o contato. Exceção: se a conversa do cliente passa por um canal intermediado que já liga o conjunto de dados da Meta ao número (configurado na tela do próprio provedor), a venda de um contato da Meta pode ir por esse canal quando a organização **não tem** conexão direta com a Meta — sem token nem dataset no CRM — **e** ligou a chave **Enviar vendas pelo canal da conversa** na mesma tela. A chave vem **desligada** (`organizations.settings.conversions.report_via_channel` ausente = desligado): o valor, a moeda, o telefone do cliente e a conversa só saem para o provedor do canal quando a empresa pede. Desligada, nem as conversas são lidas e a venda fica na pendência `sem_conexao` de sempre. Quem tem a conexão direta (ligada, desligada ou incompleta) segue por ela; a venda nunca sai pelos dois caminhos. Quem decide é a capacidade `reportConversion` do adapter do canal (`lib/channels/conversao-pelo-canal.ts`), não o nome do provedor.
2. Configure a captura da origem. Anúncio direto para WhatsApp precisa fornecer o identificador real do clique; o caminho Google usa `gclid`, `gbraid` ou `wbraid` e referência na mensagem. UTMs de site permitem identificar campanha, mas não substituem o identificador aceito pela API de conversões.
3. No funil, marque o negócio como ganho e preencha valor positivo e moeda. O consumidor `conversoes.venda` acompanha tanto `lead.won` quanto `lead.stage_changed`.
4. A tela mostra vendas aceitas e pendências. Depois de corrigir uma pendência, clique **Verificar ou tentar novamente**. Esse comando emite `ad_conversion.retry_requested`; não repete eventos comerciais nem notificações de ganho.

Falhas temporárias ficam visíveis e são tentadas novamente. No Data Manager, o protocolo fica no registro de envio: passagens seguintes consultam esse protocolo, sem repetir a ingestão. Após 24 horas sem conclusão, a pendência pede consulta manual. Reprocessar uma pendência com protocolo consulta novamente. Rejeição explícita de processamento libera uma nova tentativa após corrigir a causa.

Uma resposta HTTP de sucesso não basta: a Meta precisa confirmar `events_received`; no caminho Google anterior, o resultado por item precisa estar presente e sem falha parcial; no Data Manager, a consulta precisa confirmar `SUCCESS`. Isso comprova recebimento/processamento, **não** atribuição à campanha. Confira a atribuição no gerenciador de anúncios.

Eventos enviados com código de teste da Meta ficam como pendência de teste e não elevam o contador de vendas aceitas. Desative o código e só reporte vendas reais verificadas.

## Google: duas formas de enviar conversões

- Conexões existentes permanecem na Google Ads API. O token de desenvolvedor continua necessário para esse caminho.
- Novas autorizações usam Data Manager. Use o mesmo aplicativo OAuth configurado na instalação, habilite a Data Manager API no projeto Google Cloud e autorize o escopo `https://www.googleapis.com/auth/datamanager`. Não precisa de developer token para essa API.
- A tela oferece **Autorizar nova integração do Google** para migrar uma conexão anterior de forma explícita. Conta e ação continuam sendo informadas pela tela. A escolha da API faz parte do `state` assinado; o callback grava a API junto do refresh token cifrado.
- A conexão deve ter permissão sobre cada conta/ação escolhida. Novos envios de etapa e venda guardam a conta, a gerente (MCC), a API e a ação antes de chamar o Google. Retentativas e consultas de protocolo preservam esse destino, mesmo que a regra seja editada. Protocolos legados sem esse retrato continuam pela conexão anterior: se ela mudou, restaure o destino original para consultá-los. Não há reenvio automático para outra conta.

Configuração de instalação já existente: `GOOGLE_ADS_OAUTH_CLIENT_ID` e `GOOGLE_ADS_OAUTH_CLIENT_SECRET`; `GOOGLE_ADS_DEVELOPER_TOKEN` é específico do caminho anterior. Não há variável nova obrigatória.

Fontes oficiais consultadas em 24/09/2026 UTC:

- [Importação pela Google Ads API](https://developers.google.com/google-ads/api/docs/conversions/upload-offline): `partial_failure=true` e inspeção por item.
- [Restrições de acesso a uploads antigos](https://developers.google.com/google-ads/api/docs/deprecations): a elegibilidade histórica depende do uso anterior do recurso.
- [Ingestão Data Manager](https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest) e [consulta do protocolo](https://developers.google.com/data-manager/api/reference/rest/v1/requestStatus/retrieve).

## Consultar campanhas de várias contas Google Ads

1. Como administrador do CRM, abra **Google Ads → Desempenho no Google** e clique em **Conectar conta de leitura**. Dê um nome que a equipe reconheça, como “Unidade Centro”. Informe o ID de dez dígitos da conta de anúncios. Se o login acessa essa conta por uma conta gerente, preencha também o ID da gerente (MCC).
2. Clique em **Continuar no Google** e escolha um login com acesso à conta de anúncios informada. A consulta de campanhas usa a Google Ads API e o escopo OAuth `adwords`. Se a autorização anterior era só para Data Manager, use **Autorizar leitura desta conta**.
3. Repita para as outras contas e use o seletor do painel para consultar cada uma. Você pode usar logins Google diferentes. **Reconectar para leitura** permite refazer a autorização da conta selecionada.

No projeto Google Cloud do aplicativo OAuth, habilite a Google Ads API. Um projeto com acesso **Explorer** pode fazer as consultas sem informar um token de desenvolvedor. Confira a elegibilidade e os limites do seu projeto na [documentação de níveis de acesso do Google](https://developers.google.com/google-ads/api/docs/api-policy/access-levels).

O painel dá preferência à autorização de leitura cadastrada para cada conta. Para a conta de conversões já existente, também aceita a autorização anterior se ela permitir consultar campanhas. **Remover acesso de leitura** retira a autorização específica de relatórios. A captura pelos links do site e a configuração em **Configurações → Conversões** têm funcionamento independente.

## Escopo desta entrega

Correção e evolução da integração já distribuída no núcleo. Reutiliza contatos, funil, eventos e configuração por organização. Não cria outro CRM nem transforma o envio em requisito para o atendimento.

As vendas e etapas da Meta (`MetaEtapa:<uuid>`, 0524) usam a origem capturada no contato. As vendas (`Purchase`) e etapas do Google (`QualifiedLead` e `Etapa:<uuid>`, 0436) dão preferência ao clique registrado no próprio negócio. A exceção de compatibilidade da venda Google sem origem própria está descrita em Destinos de venda por conta. Captura web completa para Meta, atribuição por nova jornada de cliente antigo, conversões otimizadas por dados pessoais e painéis de ROAS são evoluções separadas. Não são anunciados como implementados.

## Captura Google e qualificação por etapa

CONFIRMADO no código desta entrega:

- **Captura de origem do Google Ads**, na mesma tela, configura WhatsApp, mensagem com `[ref:{token}]` e ativação do endereço. Funciona antes de conectar a API de conversões.
- O botão do site deve repassar o identificador real do clique (`gclid`, `gbraid` ou `wbraid`). Se a organização tem mais de uma conta do Google Ads cadastrada, inclua também `google_customer_id` no modelo de rastreamento ou no sufixo de URL de cada conta e repasse o parâmetro pelo botão. Use os dez dígitos da conta que veiculou o anúncio. Com uma conta só, esse parâmetro é opcional. Copiar apenas a URL fixa não preserva os identificadores. Macros não resolvidas e identificadores inválidos não comprovam atribuição. O visitante ainda chega ao WhatsApp.
- A captura persiste os tipos de identificadores e os parâmetros de campanha permitidos da query. O código curto é associado ao contato pela ingestão existente. Remover o código da mensagem impede essa associação.
- Confira a origem no próprio negócio. Para a regra que usa **Conta padrão**, o CRM conta os IDs distintos da conexão de envio, das contas de leitura em **Google Ads → Desempenho no Google** e dos destinos explícitos cadastrados nas regras, inclusive pausadas. Com uma única conta cadastrada, essa regra legada envia para ela mesmo que o clique não informe a conta ou indique outra; isso permite enviar à conta de administrador que recebe conversões de uma conta de cliente. Com várias contas, o clique precisa identificar a conta de envio. Regras com **Conta específica** sempre exigem correspondência exata, mesmo com uma única conta. Se faltar essa correspondência, o motivo aparece no histórico e o envio é ignorado. Alterar o rastreamento só identifica os próximos cliques. Em qualquer configuração, o negócio precisa ter seu próprio clique, mesmo que a ficha do contato já tenha uma origem no Google Ads.
- Em **Configurações → Conversões → O que cada etapa do funil informa ao Google Ads**, escolha a ação de cada etapa aberta. A regra existente continua usando a conta padrão da conexão. Para informar a mesma etapa a contas diferentes, use **Adicionar conta nesta etapa** e informe a conta de destino e sua ação de conversão em cada regra. Informe a gerente (MCC) apenas se o acesso passar por ela. Uma regra com destino explícito exige que o ID da conta no clique do negócio corresponda exatamente ao destino; não envia quando esse ID falta ou diverge.
- As regras de uma mesma etapa são alternativas, não uma lista de destinatários: o clique seleciona uma regra, e o CRM envia no máximo uma conversão por negócio e etapa. A mesma conta efetiva não pode ter duas regras ligadas para a mesma etapa. Pausar uma regra preserva seu histórico. Conta de destino não muda a captura do site nem a conta consultada pelo painel.
- **A autorização de envio continua sendo a conexão nativa de conversões.** Ela precisa de permissão nas contas escolhidas. Conectar uma conta somente para relatórios não autoriza o envio por essa conta. Se o Google recusar o acesso, o diagnóstico orienta conferir o ID, a gerente e a autorização. O botão **Criar no Google**, quando disponível na instalação, usa o destino da própria regra; trocar o destino no formulário limpa o ID da ação para evitar reaproveitar uma ação de outra conta.
- A escolha por regra cobre conversões de etapas abertas. Para negócio ganho, use **Destinos de venda por conta**, descrito abaixo. Nenhuma dessas configurações altera lances ou orçamentos.
- A regra começa desligada. Salvar não percorre negócios antigos: apenas movimentos posteriores à configuração são elegíveis. Arrastar e mover em lote usam `lead.stage_changed`.
- Qualificação envia uma vez por negócio, sem valor monetário; compra exige negócio ganho e respeita a configuração de valor da venda. Reentrada na etapa não gera uma segunda qualificação. Um novo negócio é outra conversão.
- `QualifiedLead` é o nome interno do registro do Google, não um evento enviado à Meta. No Google, a ação escolhida define o resultado. A Meta tem regras de etapa próprias (seção seguinte).

## Google: negócio ganho na conta do anúncio

Em **Configurações → Conversões**, cadastre um destino de venda para cada conta em
**Vendas por conta do Google Ads**. Informe a conta de anúncios, a gerente (MCC) somente
se o acesso exigir, e a ação de venda dessa conta. Reutiliza-se a autorização de
envio já conectada; ela precisa ter acesso às contas de destino. Autorizações
somente de relatórios não substituem essa autorização.

- O clique salvo no negócio escolhe um único destino. Um negócio ganho conserva
  uma única identidade `Purchase`, mesmo com dois eventos de ganho ou
  reprocessamento. Não há distribuição da mesma venda a todas as contas.
- Um destino explícito exige correspondência exata do ID da conta. Pausá-lo
  impede novos envios para ele, sem usar a conta padrão como substituta. Destinos
  pausados também contam na identificação de múltiplas contas.
- Sem destino explícito correspondente, a configuração de venda da conta padrão
  permanece como alternativa, sujeita à guarda de conta existente. Com várias
  contas, ID ausente ou diferente impede o envio e aparece no histórico.
  Uma segunda conta conectada apenas para relatórios já ativa essa proteção,
  mesmo sem destinos explícitos de venda cadastrados.
- A ação padrão pode ficar vazia quando o destino explícito tem sua própria
  ação. Valor e opção de telefone seguem as configurações existentes. Não há
  nova autorização OAuth nem ampliação do envio de dados pessoais.
- Salvar não percorre negócios antigos. O destino vale para ganhos posteriores
  à configuração ou reativação. Para trocar a conta, pause o destino anterior e
  adicione outro; o histórico permanece.
  Uma pendência antiga pode ser reprocessada manualmente após conferir sua origem;
  essa ação explícita conserva as verificações de conta e a identidade da venda.
- Conta, MCC, ação, API e horário são registrados antes do envio. Alterar a
  configuração depois não muda o destino de uma venda já preparada. Se houver
  protocolo do Google, o reprocessamento consulta esse protocolo, sem nova ingestão.
- O clique Google do negócio tem precedência sobre a ficha mutável do contato,
  inclusive quando o primeiro toque do contato era Meta. Se o negócio registra
  outra origem e o contato era Google, a venda fica no Histórico com
  `origem_google_do_negocio_ausente`, sem envio ao Google ou redirecionamento para
  a Meta. O caminho Meta continua usando a atribuição do contato; a mudança de
  precedência deste PR se limita ao Google. O caminho
  legado pelo contato só permanece quando o negócio não tem origem própria,
  existe uma única conta comprovada e não há destinos explícitos de venda. Em
  instalações com várias contas, origem ausente fica visível no histórico; o CRM
  não adivinha a conta pelo WhatsApp ou pelo nome da unidade.

Exemplo: um negócio do anúncio da conta A usa a ação de venda de A; um negócio da
conta B usa a de B. Confira o processamento no Histórico e a atribuição à campanha
no Google Ads. O rastreamento precisa preservar `google_customer_id` e um
identificador de clique aceito pelo Google.

Medir negócio ganho ajuda a avaliar quem fecha, mas não distingue sozinho primeira
consulta de retorno e não muda automaticamente as metas das campanhas. Evite dois
emissores informando a mesma venda durante uma migração de rastreador.

## Eventos por etapa para a Meta (0524)

- Em **Configurações › Conversões**, com a conexão da Meta configurada, o cartão **O que cada etapa do funil informa à Meta** liga, por etapa aberta, um evento padrão: `LeadSubmitted`, `QualifiedLead`, `InitiateCheckout`, `AddToCart` ou `ViewContent` (lista em `lib/conversoes/regras-meta.ts`, repetida no CHECK `meta_ads_conversion_rules_evento_conhecido`). Ganho é a compra e perda não é conversão: nenhuma das duas aparece ali.
- Cada etapa ligada tem também o campo opcional **Para quem veio pela página do anúncio** (`meta_ads_conversion_rules.meta_event_da_pagina`, migration 9695, #5190), que começa aceitando `Lead` (com CHECK próprio `meta_ads_conversion_rules_evento_da_pagina_conhecido`, que só admite vazio ou `Lead` nessa coluna; o CHECK de `meta_event` é outro e não mudou). Deixado vazio (**O mesmo evento**, o padrão), mantém exatamente o envio de `meta_event` para todas as origens. Com `Lead` escolhido, quem veio pela página do anúncio sai com `event_name = "Lead"` e `action_source = "system_generated"`, enquanto quem veio pelo clique-para-WhatsApp continua recebendo `meta_event` com `action_source = "business_messaging"` — nunca `Lead`. Três camadas cuidam disso, e cada uma cobre o que as outras não cobrem: no banco, quem impede `Lead` no evento **principal** (`meta_event`) é o CHECK principal (`meta_ads_conversion_rules_evento_conhecido`, que esta mudança não tocou), e o CHECK da coluna nova só limita o que cabe nela — nenhum dos dois garante que o clique-para-WhatsApp nunca receba `Lead`; a seleção pela origem do contato (`eventoMetaParaOrigem`, usada pelo `envio.handler.ts`) só aplica o campo da página a quem veio pela página; e a trava do transporte (`lib/plataformas-de-anuncio/meta/conversions.ts`) recusa `Lead` quando o envio carrega o clique do anúncio.
- **Quem conta como "veio pela página":** vale a origem do **primeiro contato** do cliente com o anúncio — a mesma que o CRM já usa nos envios à **Meta**, em todo evento de etapa e na venda (`lerAtribuicao`, lida do contato), e que o campo novo não troca por outra. Entram o link com `utm_source` da Meta e o formulário do site com clique do anúncio (#2317, `ad_click_source: "site"`). Quem chegou primeiro pela página e depois clicou no anúncio de WhatsApp continua recebendo `Lead`; quem chegou primeiro pelo clique-para-WhatsApp e depois visitou a página continua recebendo o evento principal, em `business_messaging`. A prova do `LeadSubmitted` é outra coisa e não muda por causa deste campo: hoje ela é por clique (`meta_ctwa_click_dispatches`, `lib/conversoes/clique-meta.handler.ts`); a que mora no negócio (`source_metadata.meta_capi_lead_birth_v1`, `lib/conversoes/nascimento-meta.handler.ts`) é o caminho legado.
- Sem conexão direta, com a chave **Enviar vendas pelo canal da conversa** ligada e a conversa num canal com a capacidade `reportConversion`, os cinco eventos de `meta_event` saem pelo canal (`EVENTOS_DE_ETAPA_NO_CANAL` em `lib/conversoes/regras-meta.ts`). `QualifiedLead` e `ViewContent` entraram nessa lista em 27/10/2026, quando o provedor do canal passou a aceitá-los; antes ficavam na pendência `evento_fora_do_canal`. `Lead` não está em `EVENTOS_DE_ETAPA_NO_CANAL`: sem conexão direta, vira a pendência `evento_fora_do_canal` e a tela avisa no ato pela mesma `eventoDaEtapaTemSaida`. **O registro parado guarda o evento com que nasceu** (`Lead`): voltar a escolha para **O mesmo evento** vale só para os próximos movimentos e não destrava o que já está no Histórico de envios. Para tentar de novo, use **Verificar ou tentar novamente** na linha do Histórico (com a regra da etapa ligada, o mesmo negócio entrar de novo na etapa também inicia uma nova tentativa); como o canal não repassa `Lead`, configure antes a conexão direta da Meta. Já a pendência antiga de um evento que o canal passou a repassar pode sair pelo canal na nova tentativa, sem conexão direta, se as condições do começo deste item ainda valerem nessa hora (chave ligada e conversa num canal compatível): com a chave desligada, a tentativa fica em `sem_conexao`; com uma conexão direta válida, vai por ela. Para conferir o que o canal repassa hoje: `grep -A8 'EVENTOS_DE_ETAPA_NO_CANAL = \[' lib/conversoes/regras-meta.ts`.
- O consumidor é `conversoes.etapa_meta` (`lib/conversoes/etapa-meta.handler.ts`), em `lead.stage_changed` e `ad_conversion.retry_requested`. Envia uma vez por negócio, sem valor, e só quando a atribuição do contato é da Meta (clique-para-WhatsApp, ou origem de página: link com `utm_source` da Meta ou formulário do site com clique do anúncio, `ad_click_source: "site"`, #2317). Lead do Google ou orgânico sai como `etapa_sem_origem_meta`/`sem_atribuicao`, sem linha no livro-razão. O mesmo vale para a origem de página **deduzida pelo horário do clique** (`origem_inferida_por: "horario"`): é palpite, aparece na ficha, e nunca vira etapa nem venda informada à Meta.
- A chave no livro-razão é `MetaEtapa:<uuid da etapa>`; o evento registrado para a tentativa (`meta_event` ou `Lead`) fica em `ad_conversion_dispatches.meta_event_name` — o retrato —, e é ele que o reprocessamento usa: trocar o evento principal ou o evento da página depois não rebatiza o que já foi registrado e vale só para os próximos movimentos. Se o retrato for `Lead` e, na hora do reenvio, o contato for de clique-para-WhatsApp, a tentativa que chega à trava do transporte é recusada sem falar com a rede (`recusado_pela_plataforma`), e o detalhe no Histórico diz que este registro não pode ser enviado com a origem atual e que a escolha da etapa vale para os próximos movimentos (o mínimo de identificadores exigido pela etapa e a idade do evento são conferidos antes e podem parar a tentativa com outro motivo); só com o canal, nada sai e fica a pendência `evento_fora_do_canal`. Nos dois casos ninguém troca o nome do evento.
- Trava de retroatividade: só movimentos depois de ligar a regra (ou de trocar etapa, evento principal, evento da página, ou de religar) enviam. Código de evento de teste vale para estes eventos como para a compra.
- O livro de envios guarda data e ação originais da qualificação. Alterar uma regra não muda a ação de qualificações já registradas. Pendências mostram evento e permitem reprocessá-lo individualmente.
- A origem do contato ainda segue primeiro toque; compras de clientes que retornam por outra campanha exigem a evolução de origem por jornada antes de afirmar atribuição correta nesse cenário.

Fontes do contrato Google: [identificadores e evento Data Manager](https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest), [envio de eventos](https://developers.google.com/data-manager/api/devguides/events/send-events).

Migration 0402 preserva conexões existentes e grants privados, acrescenta identificadores de clique, etapa opcional com FK composta por organização e snapshot de qualificação. A assinatura anterior da RPC de reenvio permanece compatível com compras.

Aceite do piloto: primeiro verificar captura real do identificador e da mensagem; depois mover um negócio elegível à etapa escolhida, conferir o evento de qualificação e seu diagnóstico; por fim ganhar o negócio com valor e conferir a compra. Designar um único emissor por evento durante a comparação com outro rastreador, evitando dupla contagem.

## IP e navegador do clique da Meta

- **O que é gravado:** o endereço dedicado da Meta (`/api/v1/anuncios/meta/[org]`) grava sempre `client_ip_address` (IPv4, IPv6 ou IPv4 mapeado `::ffff:a.b.c.d` validado por `ipDoClienteParaInet`, sem zona `%` nem CIDR `/`) e `client_user_agent` (ASCII imprimível `0x20`–`0x7E`, 1 a 512 caracteres após `trim`, descartado sem truncar fora disso) diretamente em `meta_ads_click_refs`; no link rastreável (`/api/v1/rastreio/[id]`), os dois campos só são gravados quando o clique traz evidência de clique na Meta (`fbclid` na requisição ou `fbc` válido — `fbp` sozinho é cookie de navegador e não conta como evidência de clique) — tráfego orgânico sem `fbclid` nem `fbc` válido (mesmo com `fbp`), páginas sem `fbclid` nem `fbc` válido ou Google por UTM sem auto-tag e sem `fbclid` nem `fbc` válido (inclusive com `fbp`) continuam gravando o clique e as UTMs sem IP nem navegador; já um link orgânico com `fbclid` válido ou o caso misto de UTM do Google sem auto-tag com `fbc` válido (e sem `gclid`/`gbraid`/`wbraid`, que mantêm precedência do Google) gravam IP e navegador. O ramo do Google com auto-tag não grava essas colunas, e nenhuma cópia vai para `contacts.source_metadata`.
- **Leitura no envio:** `fbc` e `fbp` vêm do primeiro toque gravado na ficha do contato, e IP e navegador vêm em par do clique casado mais recente com identidade e com `created_at` dentro dos 90 dias (`matched_at` preenchido, `created_at` dentro de `RETENCAO_IDENTIDADE_DO_CLIQUE_DIAS_PADRAO`, ordenado por `matched_at desc, created_at desc, id desc`, `limit 1`), apenas no ramo Meta de página/ref (CTWA e Google não mudam). O envio nunca usa clique com mais de 90 dias, mesmo que ainda não tenha sido limpo pelo cron. O campo que faltar nesse clique fica ausente, sem completar pela ficha; sem nenhum clique elegível com identidade, permanece o que já estiver em `source_metadata`. Contato restringido (anonimizado, bloqueado, pessoal ou com recusa de marketing) não leva IP nem navegador. Falha de leitura não derruba o envio e gera log estruturado sem IP nem navegador; em recusa ou erro remoto da Meta, corpos JSON nunca viram detalhe bruto em `ad_conversion_dispatches.detail` (só entram campos de texto já decodificados e redigidos, ou um diagnóstico local sem texto remoto), corpos não-JSON trocam ocorrências de IP, navegador, `fbc` e `fbp` por `[redigido]` (inclusive na forma `encodeURIComponent`). Após a redação e a substituição de surrogates isolados por U+FFFD, o trecho vindo da Meta tem teto de 400 unidades UTF-16, preservando os pares. Os prefixos locais de HTTP 429, HTTP 500 e de classificação de limite de chamadas entram depois desse corte. Erros de rede ficam fora desse teto.
- **Retenção (90 dias):** um clique com mais de 90 dias já não entra no envio nem mantém identidade após o expurgo. O cron diário `data-retention` chama `fn_expurgar_identidade_do_clique_vencida` em lotes (prazo fixo de 90 dias, piso no corpo da função, sem variável de ambiente nova) e redige `client_ip_address`, `client_user_agent` e `fbc` e `fbp` do clique (em `query_raw`) tanto nos cliques vencidos quanto nos cliques ligados a contato já anonimizado (`is_anonymized = true`), mantendo token, UTMs e `fbclid`. O relatório da rodada traz `identidade_do_clique_redigida`, `lotes_identidade_do_clique`, `identidade_do_clique_tem_resto` e `retencao_identidade_do_clique_dias: 90`.
- **Anonimização e exclusão do contato:** quando `contacts.is_anonymized` passa a verdadeiro (gatilho `AFTER UPDATE OF is_anonymized`) ou quando o contato é excluído (gatilho `BEFORE DELETE`, migration 9681), `fn_lgpd_limpar_identidade_do_clique` limpa imediatamente `client_ip_address`, `client_user_agent` e `fbc` e `fbp` do clique (em `query_raw`) nos cliques já ligados ao contato naquele momento (casados e reservados), antes mesmo de a FK soltar o vínculo na exclusão; eventual clique ligado ao contato depois da virada da flag tem a identidade redigida na próxima rodada diária do `data-retention`, conservando a linha. A cópia de `fbc` e `fbp` na ficha (`contacts.source_metadata`) sai pela anonimização, e o token, as UTMs e o `fbclid` ficam.
- **Cópia de dados do titular (LGPD):** a exportação do titular (`data.json`, gerada por `lib/lgpd/export-collector.ts`) passa a incluir os cliques da Meta casados com o contato em `meta_ads_click_refs` (`matched_at` preenchido: criação, casamento, UTM, `fbclid`, `fbc`, `fbp`, IP e navegador, omitido quando o contato não tem clique casado). A reserva da inferência por horário (`contact_id` sem `matched_at`) fica de fora: é palpite e pode ser o clique de outra pessoa. O PDF da exportação não muda.
- **`IP_DO_CLIENTE_HEADER` atrás da Cloudflare:** com `REVERSE_PROXY=cloudflared`, o `docker-compose.cloudflared.yml` já declara `IP_DO_CLIENTE_HEADER=cf-connecting-ip` no serviço `app`, porque só atrás da borda da Cloudflare esse cabeçalho é confiável. Não preencha a variável no `.env` (veja o comentário no `.env.example`). Sem o túnel, vale o primeiro salto do `x-forwarded-for` que o Caddy do kit escreve.

## Contratos e verificação

Migration 0401 adiciona API da conexão e protocolo do envio, preserva RLS/grants existentes e impede rebaixar `sent` numa execução atrasada. A RPC de reprocessamento só é executável por `service_role`; a rota exige administrador, MFA pelo guard canônico e bloqueia suporte somente leitura. Organização vem da sessão. A RPC usa lock no registro e evita dois pedidos pendentes simultâneos.

- Unitários: `conversoes-entrega-confiavel`, `conversoes-de-anuncio`, `conversao-reprocessar-rota`, `google-ads-conversoes` e `google-ads-cartao-sem-credenciais`.
- Banco: `tests/invariants/conversoes-reprocessamento-isolado.test.ts` e vocabulário banco/TypeScript.
- Navegador: `tests/e2e/conversoes-reprocessamento.spec.ts`, registrado no CI. Exige Supabase local e app construído. Não faz chamada real a contas de anúncios.
- Piloto externo necessário antes de ativar em uma instalação: clique real → mensagem recebida → negócio ganho → recibo/processamento → diagnóstico e atribuição na plataforma. Eventos e credenciais sintéticos dos testes não provam essa jornada externa.

### Living System Checklist

1. Entrada: captura pública Google configurada em `_formCapturaDeUtm`, eventos do funil e botão de reprocessamento.
2. Saída: `qualificacao.handler.ts` e `envio.handler.ts` usam os transportes em `lib/plataformas-de-anuncio/`; sem conexão direta com a Meta e com a chave **Enviar vendas pelo canal da conversa** ligada, `envio.handler.ts` usa o canal da conversa quando ele tem a capacidade `reportConversion`.
3. Registro: `ad_conversion_dispatches`, `event_log` e `ad_conversion.retry_requested` na auditoria.
4. Tela: `/app/settings/conversoes`, origem, pendência e próximo passo.
5. Porta: navegação existente de Configurações → Conversões.
6. Recuperação: retentativa transitória, consulta de protocolo e ação manual após 24 horas.
7. Configuração: `_formGoogle` mantém a conexão e a compra; `_regrasGoogle` escolhe a conta e a ação de cada regra de etapa; `_formCapturaDeUtm` configura o WhatsApp de destino. Os formulários explicam a autorização necessária e apresentam falhas de configuração.
8. Continuidade: ganho pelo humano ou pelas capacidades existentes alimenta o mesmo consumidor; falha de anúncios não interfere no atendimento.
9. Retorno: resultado altera o registro e a pendência; pedido manual volta ao mesmo consumidor, com a mesma identidade de venda.
10. Mapa: `docs/architecture/conversoes-de-anuncios.architecture.json`.

## Script para o site (captura v1)

CONFIRMADO no código: depois de salvar e ligar uma captura, **Configurações → Conversões → Script para instalar no site** oferece um trecho para copiar. Instale uma vez em cada página, antes de fechar `head`, mantendo os links normais de WhatsApp. O domínio do script vem da instalação aberta no navegador; não contém chaves ou tokens de acesso. O site deve permitir esse domínio em sua política de scripts (CSP). Em um site HTTPS, use também HTTPS na instalação do CRM. Se alterar números ou quais capturas estão ligadas, copie novamente o trecho.

O arquivo `public/rastreio/v1.js` é servido anonimamente, inclusive no Docker que já copia `public`. Identificadores Google válidos escolhem a captura Google; UTMs/fbclid sem identificador Google usam a captura de site existente. Não configura o Pixel nem acrescenta envio de conversões web à Meta. Só modifica links `wa.me`, `api.whatsapp.com/send`, `web.whatsapp.com/send` e `whatsapp://send` cujo número corresponde à captura escolhida. Links abreviados, iframes, shadow DOM e botões que abrem WhatsApp por código próprio exigem adaptação.

- A origem é mantida no `sessionStorage`, por domínio do site, instalação e organização, para a navegação na mesma aba. O script não grava cookies nem persiste entre dispositivos/domínios. Uma nova entrada explícita substitui a anterior, sem misturar identificadores; parâmetros inválidos não recuperam um clique antigo.
- `data-storage="none"` desliga leitura e gravação em storage — incluindo a leitura dos cookies `_fbc` e `_fbp` do Pixel: só os parâmetros da página atual são usados. Armazenamento bloqueado não impede o uso na página atual. A instalação deve respeitar as escolhas de armazenamento do site; se houver carregamento condicionado a consentimento, inclua o script depois dessa escolha.
- `data-rastreio-ignorar` exclui um link. Elementos adicionados depois são observados. Cliques normais, teclado e nova aba preservam a navegação nativa; o script não usa `preventDefault`.
- Só identificadores, chaves de campanha permitidos e — apenas nos destinos da Meta e links rastreáveis, nunca no Google — os cookies `_fbc` e `_fbp` válidos do Pixel da Meta atravessam; não copia a query inteira, outros cookies, campos de formulários nem o texto original do botão. O texto e número finais são os salvos na captura do CRM.
- Sem origem utilizável ou sem carregar o script, os links originais permanecem. Depois de um link apontar para a captura, a disponibilidade do CRM é necessária. O código curto é gerado apenas no clique, pelo servidor; remover o código da mensagem impede o casamento.
- A atribuição do contato continua sendo de primeiro toque. A origem de uma visita nova não altera automaticamente um contato já atribuído.

Teste de instalação: abra o site com parâmetros de uma campanha, navegue para outra página, confira o destino do botão e envie a mensagem mantendo `[ref:XXXXXX]`. Confira a origem no contato antes de habilitar conversões reais. O teste de navegador automatizado usa campanha sintética e intercepta WhatsApp; não prova atribuição final por uma plataforma de anúncios.

Living System Checklist do script: entrada = URL e capturas salvas; saída = rotas de captura e referência na mensagem; registro = click refs e origem do contato existentes; superfície/configuração = seção do script em Conversões; continuidade = mensagem normal no atendimento; falha = link original quando script/origem ausente, com roteiro de diagnóstico acima; retorno = ajustar configuração e repetir a visita de teste; mapa = site → script → captura → contato. O script não muda responsável, etapa ou decisão do agente.

## Links nomeados e script do site

Em **Configurações → Conversões → Links rastreáveis**, um administrador salva nome,
telefone internacional, mensagem e origem. Cada link tem um UUID público; a rota
`/api/v1/rastreio/[id]` resolve organização e telefone na linha persistida. Um link
inativo responde como indisponível. Editar preserva o mesmo endereço; desativar
preserva o histórico.

Para o site, copie o snippet gerado após salvar. `data-link-id` seleciona o link e
`data-whatsapp` limita os botões que serão alterados. Use um único snippet por
número na página, substituindo o snippet anterior desse número. Os atributos
anteriores `data-org`, `data-google-whatsapp` e `data-meta-whatsapp` continuam
compatíveis. `data-storage="none"` e `data-rastreio-ignorar` continuam disponíveis.

**Verificar instalação** abre o site com um desafio no fragmento da URL. O script
responde ao CRM pelo `postMessage` do navegador; o CRM exige a janela, origem,
nonce e UUID esperados. Não há busca do servidor a uma URL arbitrária. Isso prova
carregamento e botão reconhecido naquele instante, não entrega de uma conversão.
Redirecionamento de domínio, popup bloqueado ou políticas que separam a janela
podem impedir confirmação; o aviso orienta conferência manual e não afirma ausência.

O código `[ref:...]` só faz o vínculo quando chega numa mensagem do visitante.
No Google, preserve gclid/gbraid/wbraid via codificação automática; o sufixo de UTM
é complementar. UTM sem identificador de clique informa origem no CRM e não cria
identificador pago. Falha ao persistir clique mantém o WhatsApp sem ref.

Na Meta, o bloco **Parâmetros de URL da Meta Ads**, logo depois do sufixo do Google,
traz o texto pronto para o campo **Parâmetros de URL** do anúncio, em
**Rastreamento › Parâmetros de URL**. Copie com **Copiar parâmetros**. O
`utm_source` usa `{{site_source_name}}` em vez do literal `meta`: isso preserva a
rede (`fb`, `ig`, `an`, `th`, `msg`), e desde o #5416 todas contam como anúncio da
Meta. Os parâmetros `utm_campaign`, `utm_adset`, `utm_ad` e `utm_placement` são os
mesmos nomes que `origemDoContato` lê para preencher campanha, conjunto, anúncio e
posicionamento na ficha. O anúncio que abre o WhatsApp direto não precisa desse
bloco: a origem chega pelo próprio WhatsApp.

As métricas são agregadas por organização e link sobre os refs **ainda retidos**.
Cliques são acessos gravados (inclusive repetidos), contatos e negócios são distintos
por link. A retenção reduz as contagens; não são totais vitalícios nem pessoas únicas.
A mesma pessoa pode aparecer em links diferentes. Não somar como audiência única.

Destino: **núcleo**, evolução do contrato de captura/conversões já distribuído.
Sem configurar links, a operação comum e os endereços legados continuam inteiros.
Entrada: cadastro/script; saída: refs → atribuição do contato → conversões existentes.
Auditoria `ad_tracking_link.saved` aparece no histórico de auditoria. Falhas de leitura
aparecem na aba; falhas de captura geram log sem parâmetros pessoais e preservam
atendimento. O operador ajusta/desativa links pela mesma tela após observar resultados.
Não há envio automático de mensagens ao criar/testar links.
