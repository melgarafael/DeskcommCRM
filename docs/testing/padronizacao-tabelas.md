# Acompanhamento da padronização das tabelas

Este registro acompanha a mudança para paginação e ordenação consistentes. Uma lista só deve anunciar total e ordenação global quando a origem realmente os fornece. Telas por cursor mostram as páginas percorridas, sem inventar o total.

## Adaptadas

- Fila de follow-ups; contatos; empresas; pessoas; propostas; histórico e detalhe de importações.
- Membros, convites e atendentes; tokens de API; etiquetas; links rastreáveis.
- Usuários, tenants, incidentes e administradores da plataforma; auditoria e solicitações LGPD por cursor.
- Chamadas, ouvidoria, lançamentos financeiros, captações de webhooks, inscrições de cadências e campanhas de mídia (contagem restrita aos dados carregados).
- Solicitações LGPD da organização: total e páginas numeradas; com o filtro de SLA, navegação sem total, porque a rota filtra o balde depois do corte.
- Lista do funil: navegação por páginas sem total, agora pelo componente `PaginacaoPorCursor` (antes era uma cópia local do rodapé); a contagem global continua pendente de solução que preserve o desempenho.
- Execuções do agente: navegação pelo cursor da rota (antes, só as 25 mais recentes, sem acesso às anteriores).
- Comandas e contratos de honorários: modo página nas rotas (`page`, `per_page`, `meta.total`); sem `page`, o contrato antigo para token e MCP. Antes a tela cortava em 50 e 200 sem aviso. A lista de comandas usa o rodapé `compacto`, que cabe na coluna lateral.
- Explorador de dados externos: o rodapé padrão por cursor, sem total (contar uma tabela grande do banco externo custaria uma varredura).
- Uso por tenant (admin) e empresas da campanha de prospecção: a origem devolve a lista inteira; a página é um recorte na tela, com total da lista. Na prospecção, a seleção do cabeçalho continua valendo para todas as empresas.
- Clientes da cobrança (admin): página lida no banco (`range` + `count`), navegando pela URL. Antes a consulta não tinha `range` e o PostgREST cortaria em 1000 empresas sem avisar.

## Fora da padronização, de propósito

- Relatórios, métricas e painéis de mídia (top 10): são agregados; paginar esconderia o denominador.
- Telas de detalhe ou configuração com poucas linhas por construção: detalhe de usuário no admin, regras de conversão, painel do dia da agenda, fichas de módulo, seções da operação, diferença entre versões, registros do domínio de envio, listas de seleção da integração Amigo, relatório de etiquetas, parcelas de um contrato.

## Matrizes e detalhes editáveis

Itens de comanda, itens de proposta e a matriz de preferências de notificação não devem ocultar controles ou itens de uma edição por paginação automática. Isso não dispensa avaliar aparência e responsividade dessas telas.

## Validação ainda necessária

- Typecheck integral no Node 22, suíte de testes adequada ao escopo e E2E com banco local isolado.
- Prova pela tela em instalação fresca, incluindo navegação, filtros, estado vazio/erro, celular e operações afetadas.
- Medição em banco real das leituras que percorrem vários lotes, especialmente roteamento de atendentes e administração de usuários.
- Revisão final de cada tabela remanescente e do conjunto de alterações antes de atualizar o único PR.
