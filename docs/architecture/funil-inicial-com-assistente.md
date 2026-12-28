# Assistente no primeiro acesso · quadro de clientes

Em `/onboarding/funil`, o administrador da empresa pode contar como vende e ajustar as colunas antes de confirmar. O módulo Assistente do CRM precisa estar instalado e ligado na empresa. Com o recurso desligado, o passo continua oferecendo o caminho original, inclusive a sugestão que já existia na abertura da tela.

## Conectar sem sair do quadro

Apenas com o módulo ligado e uma sessão de administrador, `conexaoDoFunil` confere a escolha de `gerencial_chat` e, na ausência dela, o padrão da empresa. A tela recebe somente o estado da conexão e as opções de credencial e modelo permitidas. Uma chave em validação ou recusada mantém o caminho manual. Uma leitura indisponível oferece nova tentativa. A verificação local não atesta saldo, disponibilidade do provedor ou qualidade da resposta.

O botão **Usar chave de API** abre o cadastro de Credenciais. O servidor compara a conta e a empresa da aba com a sessão antes de gravar. **Conectar ChatGPT** só aparece com o recurso de login habilitado. A ação prepara o mesmo login assinado de Credenciais. O código de retorno e a chave ficam fora das mensagens do assistente.

Quando a credencial já atende à configuração atual, o chat abre sem regravar o padrão. Se for preciso vincular uma credencial, **Usar no assistente** confirma o modelo sugerido pelo catálogo da empresa em `PUT /api/v1/ai/providers` para `gerencial_chat`. A tela relê a configuração. As operações nativas de cadastro, login e escolha de provedor registram a auditoria. A alteração fica visível em IA › Provedores. Uma recusa do modelo permite revisar a conexão mantendo a mensagem e o quadro na aba. A edição manual continua disponível em todos os casos.

## Da conversa ao quadro

1. A página lê o quadro atual em `dadosDoPasso`. O campo de conversa entra em `QuadroClient` por uma função de renderização. Na versão assistida a edição só fica disponível quando o navegador já consegue registrar os eventos.
2. A rota `POST /api/v1/assistente-gerencial/funil` verifica a sessão, a administração da empresa, o módulo, o primeiro acesso em andamento e a identidade da aba. Usa o limite de conversa e o ponto `gerencial_chat` em IA › Provedores. O pedido inclui o rascunho e as mensagens recentes em memória. A IA recebe o quadro como dado e não recebe ferramentas de gravação.
3. Uma pergunta preserva o rascunho. Uma proposta válida preenche o editor para revisão. O servidor recusa uma resposta que perderia coluna ou repetiria um passo automático. Se a consulta falhar, o pedido e as edições permanecem disponíveis.
4. **Usar este quadro** envia a versão editada para `aplicarQuadro`. Na revisão assistida, a ação compara conta, empresa e o retrato do quadro original (ID, nome e colunas em ordem) com a leitura do servidor. A escolha do funil vem da sessão. A operação nativa `fn_aplicar_quadro_do_onboarding` grava as colunas e seus vínculos com os passos de atendimento. O estado do primeiro acesso registra a origem e a auditoria recebe `onboarding.quadro_montado`.

A conferência do retrato ocorre antes da operação nativa. Ela identifica alterações já visíveis nessa leitura. Não garante exclusão mútua entre duas gravações simultâneas. O fluxo manual mantém o contrato anterior. Nenhuma mensagem é enviada aos clientes.

## Empresa nova no laboratório

Criamos empresa e administrador fictícios no Supabase de teste, sem credenciais, vínculo de conversa ou primeiro acesso concluído. A sessão autenticada entrou por `/onboarding`. O navegador passou pelas boas-vindas, pulou as conexões de canal e a publicação de agente e chegou ao quadro. O provedor externo foi simulado localmente, inclusive a validação da chave. Nenhuma chave real foi usada neste ensaio.

1. Com o módulo desligado, o editor abriu sem chat. Ligamos a preferência apenas na empresa fictícia. Conferimos a [tela em computador](../../evidence/funil-inicial/inicio1280.png) e no [celular](../../evidence/funil-inicial/inicio375.png). **Continuar manualmente** levou o foco ao nome do quadro. O link do ChatGPT foi gerado com o domínio esperado. Não realizamos o login externo.
2. A chave fictícia compatível com o padrão habilitou a conversa sem gravar um vínculo específico. Mantivemos o nome editado na tela. Para provar o outro caminho, alteramos o padrão apenas na empresa fictícia e reabrimos a tela. Antes da [confirmação da escolha](../../evidence/funil-inicial/confirmacao375.png), a empresa tinha uma credencial e nenhum vínculo. Depois da confirmação, o banco mostrou um vínculo e a [conversa abriu](../../evidence/funil-inicial/conectado375.png) com a edição local preservada.
3. A resposta simulada preencheu o quadro. O passo continuou pendente até a confirmação. A [revisão no computador](../../evidence/funil-inicial/revisao1280.png) foi relida no banco com o nome Oficina revisada e as colunas Entrada, Orçamento enviado, Fechado e Recusado, nessa ordem.
4. Pulamos o teste de atendimento e os convites, clicamos em **Começar a usar** e verificamos `onboarded_at` preenchido e o passo do funil registrado. Excluímos a empresa, a credencial fictícia, o vínculo e o usuário do ensaio.

O banco do laboratório precisou receber a migração oficial 9758 já presente na principal. A operação nativa de provedores usa a coluna `ai_purpose_bindings.languages`. Esta contribuição não adiciona uma migração.

## Prova anterior com a IA da empresa de teste

Usamos o navegador local com 1280 e 375 px, o provedor autorizado da empresa no laboratório e um funil temporário vazio. Simulamos o primeiro acesso de uma empresa de teste já cadastrada. As imagens são recortes do aplicativo em desenvolvimento.

| Cenário | Resultado observado |
| --- | --- |
| Assistente desligado | A edição manual continuou disponível. A tela não exibiu a conversa e a rota recusou a consulta com 404. |
| Identidade divergente | Pedidos com outra empresa ou outra conta receberam 409 antes de chamar a IA. Os testes da ação também simulam divergência no momento de salvar. |
| Descrição livre | A pessoa descreveu uma marcenaria, da ligação à assinatura. A [proposta em 1280 px](../../evidence/funil-inicial/livre1280.png) incluiu medição e negociação. O quadro no banco continuou intacto. |
| Decisão comercial | No exemplo da oficina, pedimos uma [pergunta sobre o evento de ganho](../../evidence/funil-inicial/pergunta1280.png). A resposta foi o pagamento do sinal. A [proposta em 375 px](../../evidence/funil-inicial/proposta375.png) mostrou as cinco colunas solicitadas. |
| Edição e conflito | Renomeamos o quadro e trocamos Avaliação por Inspeção na bancada. Uma mudança do nome do funil no banco entre a abertura e a confirmação bloqueou o envio. Nenhum passo foi registrado. |
| Confirmação no celular | Após restaurar o estado inicial do quadro de ensaio, confirmamos a [versão editada](../../evidence/funil-inicial/edicao1280.png). A leitura direta do banco confirmou o nome, as cinco posições, os nomes das colunas, a correspondência dos passos e os desfechos de ganho e perda. A origem registrada foi IA. |

Removemos o usuário e o funil fictícios, restauramos o funil padrão, a situação do primeiro acesso e as preferências de IA. As contagens de funis, etapas e negócios voltaram às iniciais. Os registros de auditoria e consumo seguem a retenção do sistema.

Esta etapa trata do quadro inicial. A configuração de canais, agentes, automações e demais dados da empresa continua em seus fluxos próprios.
