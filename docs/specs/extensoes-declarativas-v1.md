# Extensões declarativas v1 — primeira integração

Estado em 16/set/2026: instalação, configuração e recuperação **implementadas e provadas em tela** no J25; atualizar, desfazer a última troca e remover **implementados**, com a prova em tela no J26 (o resultado de cada rodada fica no fim do PROG-021). Complementa o PROG-017 e o marco 2 do PROG-018. A autorização de arquitetura e as respostas A/A/A do DEC-004 continuam vigentes. Os relatórios [08](../research/extensoes/08-integracao-bases.md), [09](../research/extensoes/09-integracao-impactos.md) e [10](../research/extensoes/10-integracao-riscos.md) são as três investigações deste recorte.


> **Atualizado pela ADR-0003 (18/set/2026).** O perfil declarativo ganhou uma **lista fechada** de
> portas e permissões, e o metadado de loja passou a viver no catálogo. Onde este documento ainda
> disser "a capacidade `tasks.open`" no singular, a fonte é `lib/extensions/capacidades.ts` — e o
> comando que a revela está na doutrina. A migration `0282` levou a mudança ao banco.

## Jornada e limites

Um pacote publicado **depois do build** acrescenta cards de orientação no hub CRM. A pessoa abre o guia instalado e sua ação leva às Tarefas existentes. O pacote não recebe dados de tarefas, não executa código e não condiciona a disponibilidade de Tarefas à sua ativação. O administrador da instalação admite um catálogo revisado e instala; o administrador da organização ativa e configura; os demais papéis usam o conteúdo dentro do acesso habitual.

Este incremento entrega instalação inicial, configuração, desativação, reativação e recuperação de preparação interrompida. Quem administra a instalação também atualiza ou troca a versão instalada, desfaz a última troca e remove a extensão da instalação (seção "Versões"). Remoção física de linhas não existe: remover é lógico e preserva recibos, artefatos e configuração. Código isolado, dependências, dados de domínio de pacote, notificações de incidentes, reputação e publicação pública não são oferecidos neste incremento.

## Contrato do documento

Pacote JSON UTF-8 estrito, sem ZIP, comentários, chaves duplicadas, chaves `__proto__`/`prototype`/`constructor`, HTML, script, SQL, CSS, expressões ou URLs de assets. Texto é renderizado como texto. A exceção que confirma a regra é o tema (`contributions.theme`, PR #2091): ele não é CSS, é um mapa de tokens de cor — chave de uma lista fechada (`CHAVES_DE_TOKEN_DO_TEMA` em `lib/extensions/tema.ts`) e valor na mesma régua de forma da marca (`#rrggbb`, `rgb()`, `rgba()`, `var(--nome)`) —, e o CSS que o `/app` injeta é montado pelo host a partir desses tokens. Declarar um tema exige a permissão `theme.apply`. A segunda exceção é o layout (`contributions.layout`, PR #6488, issue #5977): também não é CSS nem estrutura, é o nome de uma disposição de uma lista fechada do host (`LAYOUTS_DE_EXTENSAO` em `lib/extensions/layout.ts`; hoje só `inbox-em-trilho`). Declarar um layout exige a permissão `layout.apply`; a organização escolhe aplicá-lo no cartão da extensão (`configuration.layout`), uma disposição só vale quando exatamente uma extensão ativa está com ela ligada no cartão e a oferece no manifesto (duas ligadas ao mesmo tempo empatam, e nenhuma vale), e ela é apenas o ponto de partida da tela: a escolha da pessoa (abrir ou recolher a ficha pelo botão) vence a da organização. Detalhe em [`docs/layouts-de-extensao.md`](../layouts-de-extensao.md). As estruturas de autoridade são estritas; propriedade desconhecida é erro. O formato e a API do host são separados da versão pública do CRM. Textos localizados precisam de conteúdo legível; NUL e Unicode malformado são recusados antes do banco.

```typescript
type LocalizedText = { "pt-BR": string; es?: string };
type ExtensionConfiguration = {
  density: "comfortable" | "compact";
  show_description: boolean;
  layout?: "inbox-em-trilho"; // escolha da organização; ausente = padrão do produto (PR #6488)
};
type ExtensionManifest = {
  format_version: 1;
  profile: "declarative"; // o host admite também "data" e "connected": grep -n 'profile: z.enum' lib/extensions/manifest.ts
  publisher: string; // slug ASCII minúsculo, 2–64 caracteres
  name: string; // slug ASCII minúsculo, 2–64 caracteres
  version: string; // SemVer estável x.y.z, inteiros sem zeros à esquerda
  license: "MIT";
  host_api: { min: number; max: number }; // inteiros positivos; contratos suportados: SUPPORTED_HOST_API_VERSIONS em lib/extensions/manifest.ts
  permissions: ExtensionPermission[]; // lista fechada, não vazia, sem repetição — ADR-0003
  dependencies: [];
  data: { mode: "none" };
  display: {
    title: LocalizedText;
    summary: LocalizedText;
    category: "productivity" | "sales" | "service";
    icon: "ListChecks" | "BookOpen" | "Lightbulb";
  };
  configuration: ExtensionConfiguration; // defaults; sem configuração textual livre
  contributions: {
    crm_cards: Array<{
      id: string; title: LocalizedText; description: LocalizedText;
      icon: "ListChecks" | "BookOpen" | "Lightbulb";
      blocks: Array<{ heading: LocalizedText; body: LocalizedText }>;
      action: { label: LocalizedText; capability: ExtensionCapability }; // ADR-0003
    }>;
    // opcional; exige a permissão `theme.apply` (PR #2091)
    theme?: {
      palette: "sage" | "clay" | "mist" | "plum" | "olive";
      claro: Partial<Record<ChaveDeTokenDoTema, string>>; // o que muda com o tema também vai no escuro
      escuro: Partial<Record<ChaveDeTokenDoTema, string>>;
    };
    // opcional; exige a permissão `layout.apply` (PR #6488). Só o nome de uma disposição do host.
    layout?: { id: "inbox-em-trilho" };
  };
};
type CatalogEntry = Pick<ExtensionManifest,
  "publisher" | "name" | "version" | "license" | "host_api" | "display" | "permissions"
> & { sha256: string; byte_length: number };
type ExtensionCatalog = {
  format_version: 1;
  origin: string; // origem exata, sem credencial, caminho, query ou fragmento
  revision: number; // inteiro positivo, monotônico por origem admitida
  entries: CatalogEntry[];
};
```

Parâmetros técnicos iniciais, publicados antes dos ensaios e sujeitos à medição: pacote 64 KiB; catálogo 512 KiB; profundidade JSON 12; nós JSON 20.000; 32 propriedades por objeto; 128 entradas por catálogo; 4 cards por pacote; 8 blocos por card; títulos 100 caracteres, resumos/descrições 400, corpo 2.000; 8 extensões ativas por organização; 8 catálogos admitidos e 128 identidades instaladas/em preparação por instância; versão do pacote com até 64 caracteres; revisão de catálogo entre 1 e 999.999.999; download com prazo total de 15 segundos. Não são capacidade de VPS nem SLA demonstrados. O limite de bytes conta o corpo realmente lido; o cabeçalho só antecipa recusa. Transporte comprimido é recusado neste perfil.

O host preserva os contratos fechados API2 e API3: a faixa do pacote precisa conter pelo menos um dos contratos suportados. Os três artefatos API2 já publicados continuam com os mesmos bytes e faixa2–2; não é um aumento global que os torne incompatíveis. O contrato API1 continua fora do conjunto suportado.

O vocabulário de turno (`turn.send`, `turn.handoff`, `turn.context` e `turn_flow`) pertence ao contrato API3. Um manifesto ou entrada que anuncie turno com mínimo inferior a3 é recusado, inclusive uma faixa2–3. O parser antigo conserva sua lista fechada e recusa o catálogo que contenha esse vocabulário, antes de substituir a admissão existente. O feed público API2/rev1 com três pacotes permanece separado e imutável. Candidato com quatro e retorno com três são snapshots distintos da mesma origem; o retorno precisa de revisão maior que a já admitida, pela tela normal, sem reduzir revisão no banco. Retirar laudos do catálogo não remove sua instalação: remover pela gestão preserva histórico/configuração e vem antes do retorno ao host antigo.

Uma função compartilhada verifica compatibilidade na instalação, ativação, leitura de card/guia e resolução de ação. Recusa API fora da faixa, formato, perfil, capacidade ou dependência não suportados. Revalidar o manifesto persistido impede que um upgrade do CRM interprete cegamente um contrato anterior. Fallback de texto é pt-BR e fica indicado quando não há tradução para o idioma escolhido.

## Versões: atualizar, desfazer a última troca e remover

### Gancho antes da IA (host API 3, #3076)

`contributions.turn_flow` declara gatilhos por idioma (com coocorrência literal opcional de intenção), perguntas por campo e desfecho
(`assumir`, que conclui a coleta, ou `passar_para_humano`). O contrato executável é
`lib/extensions/fluxo-do-turno.ts`; a lista fechada de capacidades está em
`lib/extensions/capacidades.ts`. O host exige `turn.send` e, para passagem, também
`turn.handoff`, derivadas do desfecho e validadas no parse do manifesto.

Instalar não concede esses efeitos. `organization_extensions.accepted_permissions`
nasce vazio; o administrador da organização concede o conjunto explicitamente pela
gestão de extensões. Serviço e `fn_extensions_configure` revalidam a cobertura. Salvar
sem concessão nova preserva o aceite; desligar continua permitido. A cobertura por
subconjunto é uma defesa adicional: **não muda** a recusa de trocar permissões entre
versões descrita abaixo e na doutrina 6-bis.

O gancho roda depois dos silenciadores e antes do roteiro e da IA. Os envios passam
pela cadeia habitual e a passagem usa `performHumanHandoff`, com campos na passagem
protegida pela autorização da conversa. Atividades `extension_turn_assumed` e
`extension_turn_returned` registram identidade, fluxo e motivo, sem respostas coletadas.

O estado temporário em `conversations.metadata.gancho_de_extensao` guarda as revisões
já existentes da instalação e do vínculo da organização, junto ao id da instalação. Troca de versão, reversão,
reinstalação ou configuração do vínculo invalidam a coleta em andamento: a próxima
mensagem volta à IA, o estado é apagado e a devolução é registrada. Estado legado sem
revisão também é invalidado. Leituras normais não aumentam revisões. Desligar a última
extensão recolhe estado no próximo turno; reativar sem mensagem no intervalo também
não retoma a coleta, pois a revisão do vínculo mudou.

O enriquecimento é fechado e limitado à mesma lista de perguntas: `opcoes` tem valores e
sinônimos literais; `quando` só referencia uma opção declarada antes; `encerrar_quando`
leva direto ao desfecho; `extrair` aceita apenas data e marcador literal da mensagem
atual. Não há grafo, expressão, regex do pacote, JavaScript nem executor de terceiro.
Uma opção ambígua não é inferida; campo livre do histórico não é herdado.

`contexto` exige a declaração de `turn.context`. A leitura é opcional e tem botão próprio
na gestão: autorizar envio/passagem não a concede. Sem aceite de leitura a coleta ainda
funciona, apenas com a mensagem atual e seu estado. Com aceite, o host resolve somente
uma opção a partir de OUTBOUND já selecionado por `getLeadContext`, com os ids da linha
provando a mesma organização e conversa. A proveniência não enumerável fica fora do
prompt/orçamento; se ausente, inclusive após uma transformação que a descarte, o item
não é usado. Nenhuma nova consulta de histórico, outro contexto do CRM ou dado pessoal
livre é entregue ao pacote; o log também não recebe o texto.

O consumidor `consulta-de-laudos` preserva a decisão 139/167 (A): patologia passa
imediatamente para checagem humana; biópsia coleta nome/data de cirurgia/médico;
radiologia coleta nome/data do exame/tipo. Pergunta apenas pendências e reaproveita
valores explícitos da mensagem atual. Os textos e categorias pertencem ao JSON, sem
regra clínica no host. Os idiomas do turno são os de nível `completo` em
`REGISTRO_DE_IDIOMAS` (`lib/i18n/registro.ts`), derivados e nunca listados à mão: hoje
português e espanhol. O inglês, o híndi e o hinglish do #3063 estão guardados em
`extensoes/fatias/consulta-de-laudos-en-hi.json`, fora do catálogo, e entram quando o
idioma estiver no registro com nível que aparece e mantenedor. O estado tem saída por outra intenção ou teto de
mensagens sem progresso; foto/áudio posterior ao encerramento não deixa a IA muda.

A identidade nova é obrigatória pela 6-bis, pois pede outra permissão. Os bytes do
exemplo linear da fonte #3474 ficaram preservados na fixture
`tests/fixtures/extensoes/laudo-linear-fonte3474.json`; ele nunca integrou a main e não
é anunciado como equivalente ao #3063. Seus bytes de proveniência permanecem arquivados;
o host recusa esse exemplo porque ele anuncia efeitos de turno como API2. A adaptação é medida em unidade; banco real e
jornada fresca em tela ainda são pendentes e o #3063 não é encerrado por este estado.

### Troca de artefato

O perfil é declarativo e a configuração segue um esquema do host, então não existe dado de domínio do pacote para migrar. "Atualizar" é trocar o ponteiro do artefato da instalação; "desfazer" é trocar de volta. Artefatos continuam imutáveis e nunca são apagados.

**Precondição.** Toda troca de ponteiro exige `expected_installation_revision`, a revisão da linha de `extension_installations` que a tela exibiu (`null` quando a tela não viu linha para a identidade). A revisão sobe em toda conclusão de instalação e atualização, em desfazer e em remover; configurar não mexe nela, porque é estado da organização. Divergência é `409 extension_version_changed`, e a tela recarrega. A revisão pega o que a comparação por artefato não pega: remover e reinstalar a mesma versão, ou ir de A para C e voltar a A.

**Atualizar ou trocar** (inclusive para versão menor) usa a mesma porta da instalação. Para uma identidade ativa no mesmo catálogo com outra versão, o recibo nasce `update`, com a revisão, o artefato e a versão de origem. Download, validação e conclusão são os da instalação. Os vínculos das organizações não mudam: ativação, configuração e revisão ficam como estavam. O recibo concluído guarda de/para e quantas organizações estavam com a extensão ativa.

**Desfazer a última troca** (`POST :id/revert`) troca o artefato vigente com o anterior e é a própria inversa. Não baixa nada, então funciona com o catálogo fora do ar. O histórico guarda **um** passo: depois de 1.0 → 1.1 → 1.2, desfazer leva a 1.1, e a 1.0 só volta pelo catálogo, se a revisão admitida ainda a listar. A compatibilidade da versão de destino é conferida antes da RPC; um anterior incompatível deixa o botão desabilitado com o motivo.

**Remover da instalação** (`POST :id/remove`) grava `removed_at`/`removed_by`, sobe a revisão e desliga, em todas as organizações, só os vínculos **ativos**, com `deactivated_by_removal_at` e a configuração preservada. Nenhuma linha é apagada. A instalação sai do hub e do guia (o guia responde `410 extension_removed`), e configurar recusa com o mesmo código. Na aba Instaladas, qualquer pessoa de uma organização que a usava, inclusive quem também administra a instalação, vê o card somente leitura "Removida", dos mais recentes até 128. Para quem administra a instalação, ela aparece como "Reinstalar" no catálogo DE ONDE FOI INSTALADA, enquanto esse catálogo estiver admitido e listar a identidade. Se ele não listar mais, não há reinstalação pela tela e o card "Removida" fica. Instalar a mesma identidade a partir de outro catálogo cria outra instalação, sem os vínculos e sem a marca da remoção (não se migra instalação entre origens). A marca da remoção num vínculo só sai quando a organização ativa de novo: uma organização que não reativou depois de uma reinstalação continua contada como "a usava" numa remoção seguinte. Remover vale por instalação: a mesma identidade admitida por outro catálogo é outra instalação e continua ativa. Cada organização desligada recebe na própria auditoria (`/app/audit`) a ação `extension.deactivated_by_removal`, distinta da desativação que a própria organização faz, com `metadata.reason = "installation_removed"`. A exceção é a da auditoria sem bloqueio: se a resposta se perde depois do commit e a repetição devolve `applied_now` falso, o recibo e o card "Estava ativa até…" registram a remoção, e a auditoria das organizações não.

**Reinstalar** é a instalação pelo catálogo sobre a linha removida, com a revisão dela. A conclusão limpa a remoção e o anterior e sobe a revisão. Os vínculos voltam **desativados** e mantêm a marca da remoção, de onde a tela da organização tira "Estava ativa até ser removida…": a plataforma não reativa uma decisão que é da organização.

**Regras do formato 1 que a troca de versão depende:**

1. `contributions.crm_cards[].id` é identidade estável entre versões. A abertura envia o `card_id`, e a rota recusa com `409 extension_card_unavailable` o card que a versão vigente não tem.
2. Os defaults de `configuration` de uma versão nova não alcançam organizações que já configuraram.
3. Sair do catálogo não revoga a instalação nem impede desfazer; a confirmação avisa. Remover é a ferramenta para tirar uma versão ruim.
4. A mesma versão com digest diferente é conflito (`extension_version_conflict`) contra o artefato vigente, o anterior e o da linha removida.

**Leituras entre organizações.** A leitura de um recibo por quem administra a instalação se limita aos recibos da plataforma e aos da organização ativa. `fn_extensions_installation_counts(p_actor)` confere no banco, como as funções que escrevem, que o ator administra a instalação, e devolve, por instalação, quantas organizações estão com a extensão ativa e quantas foram desligadas pela remoção e ainda não reativaram. É exceção declarada à regra "service role filtra `organization_id`": a leitura atravessa organizações, e por isso devolve só números, nunca ids, e só a quem administra a instalação.

**Recusado por escrito:** auditoria por organização em atualizar e desfazer (nenhuma linha da organização muda; a versão vigente aparece no card e no cabeçalho do guia, e a auditoria da instância registra o ato com a contagem de organizações ativas, exceto quando a resposta se perde e a repetição devolve `applied_now` falso: aí só o recibo registra); histórico de mais de um passo; tratar saída do catálogo como revogação; troca sem precondição; migrar instalação, com seus vínculos, entre origens; versão por organização; remover com preparação da mesma identidade em curso (cancele antes); admin de organização desfazendo ou removendo; aviso ativo às organizações (banner, e-mail). Mudança de permissões entre versões **é recusada** desde a ADR-0003 e a migration 0282: concluir atualização e desfazer devolvem `extension_permissions_changed`. (Este parágrafo dizia que a troca era "impossível porque a admissão força `[\"navigation.tasks\"]`" — a premissa venceu quando o contrato passou a admitir a lista fechada, e a recusa que ele prometia foi construída junto.)

## Confiança e download

O piloto usa **catálogo imutável admitido manualmente**: o dono da instalação fornece pela tela um arquivo de catálogo obtido de uma fonte que já confia, fora da resposta remota a verificar. A tela explica essa procedência. O host registra ator, instante, origem, revisão e SHA-256 dos bytes fornecidos. Copiar o hash do próprio servidor não prova autoria. Revisão inferior ou mesma revisão com conteúdo diferente é recusada. Admitir nova revisão invalida preparações antigas; instalações já concluídas permanecem locais.

É uma implementação restrita do ponto de admissão, **não TUF**. Não oferece descoberta autenticada automática, expiração, rotação delegada de chaves ou conhecimento de revogação offline. O marketplace público continua condicionado ao verificador mantido e à operação de confiança descritos no PROG-017 §11. Não haverá protocolo criptográfico próprio. A saída estável do ponto de confiança é identidade, versão, tamanho, digest e evidência de admissão; armazenamento, download e ativação não dependem do mecanismo que a produziu.

A UI pede instalação por catálogo/publicador/nome/versão. O servidor constrói apenas `/packages/<sha256>.json` na origem admitida. Não aceita URL de pacote do navegador. HTTPS/certificado válidos, sem redirects, cookies ou credenciais. DNS é resolvido e os endereços admitidos ficam vinculados à conexão real, preservando Host/SNI; endereços especiais IPv4/IPv6 são recusados. Não copiar a janela de rebinding do helper atual de webhooks.

Exceção do laboratório: `EXTENSIONS_LOCAL_CATALOG_ORIGIN`, opcional e vazio por padrão, admite **uma origem HTTP exata em 127.0.0.1** somente quando `NEXT_PUBLIC_APP_URL` também é loopback. Origem fornecida pelo pacote/tenant nunca ativa essa exceção. Deve constar em `lib/env.ts` e `.env.example`, sem alterar o funcionamento de instalações existentes.

O catálogo de ensaio é processo separado, com banco SQLite próprio e artefatos imutáveis; não usa o banco do CRM. Publicação local e exportação do arquivo de admissão acontecem por CLI. Sua indisponibilidade só impede novos downloads. O Next não precisa de filesystem persistente, Docker socket, DDL ou processo executando código de pacote: os documentos admitidos ficam no banco local do CRM.

## Persistência e autoridade

Tabelas de framework: `extension_catalogs` (origem/revisão atual/admissão), `extension_artifacts` (documento UTF-8 original, digest, tamanho e manifesto imutáveis), `extension_installations` (identidade estável e ponteiro do artefato), `organization_extensions` (estado/configuração/revisão por organização) e `extension_operations` (recibo durável). Instalações e artefatos não são cópias de skills.

Tabelas de instância ficam fechadas a anon/authenticated. Vínculos de organização podem ser lidos por membro vigente sob RLS, sem INSERT/UPDATE/DELETE direto. Escritas do framework são RPCs `service_role` apenas, revogadas de PUBLIC e anon/authenticated, com busca de schema fixa. Além do guard HTTP de papel/MFA/suporte, cada RPC revalida no banco o ator e a organização/papel atuais. O ator vem de getUser, a organização do resolvedor canônico; nenhum dos dois é aceito do corpo HTTP.

API de admissão, instalação, atualização, cancelamento de preparação, desfazer e remoção exige plataforma com escopo `full`, ausência de acompanhamento de suporte e sessão com verificação em duas etapas quando a política da plataforma a exige ou quando a pessoa já tem um fator cadastrado. Ativação/configuração exige `requireRole("admin")`, com guarda de suporte para escrita. Neste perfil, configurar exige membership administrativo real e sair do acompanhamento de suporte; não é criada uma autoridade delegada nova por callback. Leitura/uso exige viewer. Cada concessão de `navigation.*` só abre uma porta já existente; não cria autoridade sobre a tela de destino e não dá leitura dela ao pacote.

Configuração e ativação usam revisão esperada, chave idempotente e transação com lock da organização para o teto agregado. Desativar preserva configuração; reativar não a substitui pelos defaults. Repetição da mesma chave só retorna o mesmo recibo se o pedido for idêntico. Conflito de revisão exige recarregar; não sobrescrever uma edição mais nova.

Leitura da gestão/guia/recibo, configuração e abertura de Tarefas exigem a precondição HTTP `X-Expected-Organization-Id`, contendo a organização apresentada pela tela. Depois do guard, a rota compara esse valor com a organização canônica da sessão: divergência é `409 extension_context_changed`; ausência ou formato inválido é 400. O header nunca escolhe organização nem concede acesso. Isso fecha a janela em que outra aba muda o cookie entre a renderização e o clique. A interface invalida o snapshot divergente e recarrega o contexto; o recibo de configuração devolve também `organization_id` para conferir a resposta.

## Operação recuperável e atualização do core

Preparação grava a identidade admitida e o recibo **antes** do download. Download não produz efeitos de domínio; conclusão verifica novamente admissão vigente/bytes/manifesto e publica artefato, ponteiro e recibo na mesma transação. Resposta perdida é resolvida lendo o recibo. Repetir preparação é seguro porque apenas a conclusão transacional publica. Repetir a conclusão compara com o artefato que ela publicou, e não com o ponteiro de agora, para que um desfazer posterior não faça a repetição acusar pacote adulterado. Toda RPC que escreve devolve `applied_now`, e a auditoria só grava quando ele é verdadeiro.

Tipos de recibo: `catalog_admission`, `install`, `update`, `revert`, `removal`, `configure`; só `configure` pertence a uma organização. Estados: `preparing`, `completed`, `failed`, `cancelled`; só `install` e `update` preparam. Falha guarda código estável com texto/proximo passo resolvidos pelo host, sem corpo remoto. Uma preparação interrompida aparece com **Verificar instalação**, **Verificar atualização** ou **Verificar troca de versão** (reler e retomar o mesmo recibo, com a revisão que a preparação encontrou) e com **Cancelar preparação**, **Cancelar atualização** ou **Cancelar troca de versão**. Retomar é só de quem pediu, porque o banco confere o ator; para os demais administradores da instalação a tela explica isso e oferece só cancelar. Um pedido cancelado por outra pessoa durante o download não é anunciado como sucesso para quem pediu. Um recibo de tipo ou estado que esta versão não conhece sai da lista com registro em log, em vez de derrubar a gestão; a leitura direta responde `409 extension_operation_unreadable`. Cancelamento é transacional: uma conclusão tardia não pode publicar depois dele. Não inferir sucesso ou fracasso só por timeout da tela.

Antes da mutação, o navegador precisa confirmar a persistência do UUID de reconciliação. Cada recibo ocupa uma chave própria, separada por ator e organização, para que duas abas não sobrescrevam listas inteiras. Falha do armazenamento bloqueia o envio e oferece recuperação visível. Um 404 sem o erro JSON canônico de operação não encontrada conserva o recibo; uma consulta confirmada o resolve independentemente da janela do histórico recente. A leitura inicial acontece depois da hidratação, e alterações do armazenamento são sincronizadas entre abas.

Preparação/conclusão e criação de `system_update_runs` compartilham coordenação transacional no banco. Nova atualização do core é recusada enquanto há preparação de extensão (`install` ou `update`); preparar, concluir e desfazer são recusados durante atualização `dispatched` com menos de 15 minutos, a mesma régua de `RUN_STALE_AFTER_MS`. Um `dispatched` mais velho é, para o próprio app, desfecho desconhecido e não trava a publicação. Remover não consulta a atualização do core: tirar só reduz o que está ativo. Um trigger do framework no INSERT/transição para dispatched do atualizador aplica o mesmo lock. Cancelar/retomar prepara a saída da espera sem desbloquear uma execução antiga capaz de publicar. Esta coordenação cobre o atualizador pelo app; execução externa/manual do kit mantém sua responsabilidade de manutenção e deve ser declarada como limite, sem anunciar exclusão global de processos.

Auditoria registra admissão/instalação/atualização/desfazer/remoção/configuração/desativação/cancelamento, ligar/desligar do módulo `connected` (`extension.switched`), a geração de um novo segredo dele (`extension.secret_rotated`) e cada token curto que ele busca (`extension.token_issued`), e a mudança das áreas que a organização consentiu a ele (`extension.consent_changed`), com IDs/versão/revisão, sem pacote bruto ou dados de tarefa. O recibo é a prova da operação; auditoria fire-and-forget é complementar. A UI mostra estado, origem, permissões e destino de uso. Ao foco/reconexão e após mutação, reconsulta o servidor; resposta de organização antiga é descartada. A rota direta e a ação verificam estado atual, mesmo com página antiga aberta.

## Interfaces de integração entre as tarefas

Módulo puro `lib/extensions/manifest.ts`: tipos acima; `parseManifest(bytes)`, `parseCatalog(bytes)`, `checkCompatibility(manifest): { compatible: boolean; reason: string | null }`, `validateArtifact(bytes, entry): Promise<ExtensionManifest>`; `configurationSchema` e `localize(text, locale): {text: string; fallback: boolean}` exportados. `lib/extensions/download.ts`: `downloadArtifact(origin, entry, policy): Promise<Uint8Array>`; policy tem `localCatalogOrigin` e `appUrl`. Erros tipados em `lib/extensions/errors.ts`, sem dados brutos em mensagens públicas.

RPCs retornam JSON com registro pós-operação; assinaturas:

- `fn_extensions_admit_catalog(p_actor uuid, p_operation uuid, p_snapshot jsonb, p_digest text)`.
- `fn_extensions_prepare_install(p_actor uuid, p_operation uuid, p_catalog uuid, p_publisher text, p_name text, p_version text, p_expected_installation_revision integer)`.
- `fn_extensions_finish_install(p_actor uuid, p_operation uuid, p_manifest jsonb, p_sha256 text, p_byte_length integer, p_document text)`.
- `fn_extensions_fail_install(p_actor uuid, p_operation uuid, p_error_code text)`.
- `fn_extensions_cancel_install(p_actor uuid, p_operation uuid)`.
- `fn_extensions_configure(p_actor uuid, p_organization uuid, p_installation uuid, p_operation uuid, p_expected_revision integer, p_enabled boolean, p_configuration jsonb)`.
- `fn_extensions_revert_install(p_actor uuid, p_operation uuid, p_installation uuid, p_expected_installation_revision integer)`.
- `fn_extensions_remove_installation(p_actor uuid, p_operation uuid, p_installation uuid, p_expected_installation_revision integer)`.
- `fn_extensions_installation_counts(p_actor uuid)`, só números por instalação (ver "Leituras entre organizações").

O formato dos registros e códigos SQL será publicado pelo implementador de banco antes da integração de APIs. Erros são códigos enumerados, nunca texto do pacote; a frase e o status de cada um moram em `lib/extensions/erros-do-banco.ts`, e um teste exige ali todo código que a migration levanta. Os tipos gerados do Supabase vêm do banco aplicado, sem edição manual.

Portas HTTP sob `/api/v1/extensions`: GET lista; POST `catalogs` admite bytes do arquivo (`application/json`, chave em `Idempotency-Key`); POST `install` pede/retoma instalação, atualização, troca e reinstalação (corpo com `expected_installation_revision`); GET `operations/:id`; POST `operations/:id/cancel`; PUT `:id/configuration`; GET `:id` lê guia ativo; POST `:id/open` resolve a capacidade do cartão por mapa constante do host, após revisão, estado e existência do `card_id`; POST `:id/revert` e POST `:id/remove`, com `Idempotency-Key` e corpo `{expected_installation_revision}`. Corpos com limite, schema estrito e `ok`/`fail`; leitura `no-store`.

Gestão em `/app/extensions`, declarada no catálogo canônico de navegação; uso em `/app/extensions/[id]`. Cards ativos entram por contribuição tipada no NavHub CRM, com links a essa porta genérica. Nenhum href arbitrário vai ao shell. A gestão pode ser vista por membros, mas ações administrativas aparecem apenas a quem pode executá-las.

## Prova e laço de retorno

Validações de parser/rede hostil; banco real para RLS/RBAC, repetição/revisão, cancelamento tardio, conflito de versão e concorrência com atualização; baseline fresco e reaplicado. E2E real instala pacote publicado após o build, ativa em A sem afetar B, configura, usa guia e cria/conclui tarefa pela UI existente; desativa, abre URL antiga, reativa e confere preservação. O J26 atualiza de 1.0.0 para 1.1.0 com A ativa, desfaz com o catálogo desligado, recusa a aba antiga, remove, reinstala e reativa. Ensaia download inválido/interrompido, repetição de pedido, catálogo desligado, reinício/reconexão, troca de organização, papéis negados, tela estreita, teclado, marca e espanhol. Captura screenshot/trace e inspeciona backend.

| Pergunta da doutrina | Artefato implementado neste incremento |
|---|---|
| Quem alimenta? | `CatalogAdmission` recebe o arquivo revisado; o servidor baixa bytes da origem admitida por `downloadArtifact`. |
| Quem recebe a saída? | `NavHub`, `ExtensionGuide` e a porta nomeada que o cartão pede, resolvida em `lib/extensions/capacidades.ts` para uma tela já existente. |
| Que registro emite? | `extension_operations` é o recibo transacional; `audit()` emite ações `extension.*` em `api_audit_log`, como registro complementar. |
| Onde o registro aparece? | `ExtensionOperations` exibe recibos na gestão; a auditoria complementar aparece em `/admin/audit` para a plataforma e em `/app/audit` para a organização, onde a remoção deixa `extension.deactivated_by_removal`. |
| Por qual porta se chega? | Entrada Extensões no `NAV_CATALOG` de `lib/navigation/catalogo.ts`, grupo Organização › "Sua empresa" (visível a todo membro; ações só para admin); cards ativos também abrem os guias pelo hub CRM. |
| Qual o próximo passo garantido? | Preparação persistida (instalação ou atualização) oferece retomar a quem pediu e cancelar a qualquer administrador da instalação; falhas explicam o motivo e a nova tentativa. Uma versão com defeito tem saída: desfazer a última troca ou remover da instalação. O guia não cria demanda própria: a tarefa continua no domínio e na jornada existentes. |
| Onde se configura? | `InstalledExtensionCard` permite ativar, desativar, mudar densidade e descrição; `fn_extensions_configure` verifica papel, organização e revisão. |
| Qual a continuidade IA ↔ humano? | Este perfil só apresenta texto e abre uma tela existente. Não cria ferramentas de IA, handoff, envio ou autoridade nova; essas integrações pertencem aos marcos seguintes. |
| O que muda quando há erro? | A operação guarda falha/cancelamento ou permanece reconciliável; a gestão relê o recibo e orienta corrigir o catálogo/arquivo antes de novo pedido. Não repete efeito incerto nem altera outra organização. Uma versão publicada com defeito volta pelo desfazer, sem depender do catálogo, ou sai de todas as organizações pela remoção; cada organização desligada vê o motivo na própria auditoria e no card "Estava ativa até…". |
| Onde está o mapa? | `docs/architecture/extensoes-declarativas.architecture.json` conecta admissão, download, persistência, configuração, hub, Tarefas, recibos e auditoria. Seu estado separa implementação de provas concluídas. |

Essas respostas identificam o código implementado; o aceite de suas jornadas depende das provas registradas no PROG-021.

Referências de implementação consultadas: [jsonc-parser, Microsoft](https://github.com/microsoft/node-jsonc-parser), para scanner/parser com recusa dos erros; [ipaddr.js](https://github.com/whitequark/ipaddr.js), para classificação de endereços. Conferir APIs e versões instaladas antes do uso. São bibliotecas auxiliares; não conferem confiança ao catálogo.
