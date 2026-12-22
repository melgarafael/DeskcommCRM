# O caminho por arquivo (para técnico ou agência) — o que existe hoje e o que não existe

## O que foi medido no código (setembro de 2026, v1.17.0)

Os dois primeiros itens foram reconferidos em dezembro de 2026 e mudaram. Os outros três seguem
como medidos em setembro, sem nova conferência.

- A chave de API (`dsk_…`, tela Configurações › API Tokens, na seção Dados e acesso) deixou de
  valer só na porta do MCP (`/api/mcp`): parte das rotas REST também a aceita. Para saber quais,
  rode `cd lib/auth/portas-de-token && grep -n '"/api/v1' configuracao.ts operacao.ts leitura.ts`
  (as três listas de caminhos que deixam o token passar) e
  `grep -rl resolveAuthDual app/api/v1/ai app/api/v1/pipelines --include=route.ts` (as rotas de IA
  e de funil que o aceitam em pelo menos um método). Nas de configuração o token precisa de
  `config:read` ou `config:write` e do papel de administrador marcado nele. Nem todas aceitam:
  a de credencial de IA (`app/api/v1/ai/credentials/route.ts`) segue só de sessão, e numa rota que
  aceita token um método pode continuar só de sessão.
- O MCP ganhou ações sobre o agente que **já existe**: ler a versão, salvar rascunho, testar,
  publicar e reverter (`grep -o 'name: "crm_[a-z_]*"' lib/mcp/tools/agentes.ts`). Continua sem
  ferramenta que **crie** agente, roteador, fluxo de follow-up, fonte de conhecimento ou
  credencial. Para conferir, `grep -rhoE 'name: "crm_[a-z_]+"' lib/mcp/tools/catalogo/` lista
  todas as ferramentas do catálogo pelo nome. Filtrar por `create`, `save` ou `publish` não basta:
  há ferramenta que cria com outro verbo no nome, como `crm_enroll_followup_flow` e
  `crm_book_appointment`.
- A **sessão de admin por cookie**, a mesma que a tela usa, continua sendo o caminho que cobre
  todas as rotas de configuração (`/api/v1/ai/**`, `/api/v1/pipelines/**`), e é recusada sem o
  segundo fator quando a pessoa tem verificação em duas etapas ligada.
- Publicar um agente é uma função do banco que só o `service_role` executa, e que valida:
  credencial ativa e validada do mesmo provedor (ou chave da instalação, com uma flag explícita),
  número com status WORKING, modelo existente no catálogo e sem depreciação. Versão publicada é
  **imutável**.
- Fonte de conhecimento criada por SQL **nunca indexa**: a indexação nasce de um evento que só a
  rota emite, e precisa do worker de pé e da chave de embeddings.
- Credencial de IA não nasce por SQL: é cifrada com a chave da instalação (`AI_CRED_AES_KEY`) e só
  vira "validada" quando a validação em segundo plano roda.

O guia segue aplicando **pela tela**: a credencial de IA só nasce por ali, e montar um cliente
inteiro por token não foi medido. SQL serve para **ler** (auditar o que foi montado), não para
configurar.

## O que dá para fazer por arquivo hoje

- **Ler e conferir**: com a connection string do `.env` da instalação (`SUPABASE_DB_URL`), consultas
  agregadas mostram o que existe — agentes e versão publicada, roteadores e membros, fluxos ativos,
  fontes e status de indexação, memória publicada. O guia `deskcomm-metricas` traz consultas prontas.
- **Preparar o conteúdo**: todo o pacote (prompt, FAQ em pares, documentos, intenções, fluxos
  descritos) vive em arquivos que a pessoa cola nas telas. É o que este guia gera.
- **Importar skills do produto**: um `.zip` com `SKILL.md` (nome, descrição, palavras-chave) sobe
  em IA › Skills › Importar.

## O que NÃO existe (e é o próximo passo, se o mantenedor decidir)

Um script `pnpm cliente:montar <pacote.json>` que, rodando numa máquina com o repositório,
`node_modules` e um `.env` apontado para a instalação do cliente (service role), chame as mesmas
funções internas que a tela chama — criar funil e etapas com o mapa do agente, subir fontes e
emitir o evento de indexação, publicar memória, guardar credencial e esperar a validação, criar
agente e versão, publicar pela função do banco com a flag certa, criar roteador e membros,
publicar fluxos depois da validação semântica do grafo. O desenho existe (as funções estão
nomeadas na investigação de 10/set/2026 registrada em "Decisão Implementações/DEC-003"); a
implementação e a prova num Supabase local ficaram fora deste ciclo. Até lá, a resposta honesta
para "dá para automatizar?" é: **o conteúdo sim; a aplicação, em parte** (as rotas que aceitam
token, listadas pelos comandos acima; o resto, pela tela).
