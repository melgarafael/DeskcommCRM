---
impacto: capacidade_nova
secao: adicionado
titulo: O painel do Google Ads mostra o nome da campanha e do grupo em vez do número
---

Quando os anúncios usam o rastreamento padrão do Google Ads ({campaignid} e {adgroupid}), os negócios chegavam ao CRM só com o número da campanha e do grupo, e era isso que aparecia em Análise › Google Ads, na aba "Resultados no CRM". Agora, se houver uma conta de leitura conectada, o painel busca no Google o nome de cada campanha e grupo daquela conta, guarda por um dia e mostra "Nome (número)". Sem conta conectada, ou se o Google não responder, o painel continua mostrando o número como antes.

Efeito nos números: quando a campanha chegou só como número na UTM e esse número é de uma campanha da conta conectada, os ganhos desses negócios passam a entrar na aba "Desempenho no Google" daquela campanha, e o custo por ganho dela pode mudar. Na própria aba "Resultados no CRM", um negócio que trouxe a campanha só como número na UTM e outro que trouxe o mesmo número como ID explícito, que antes apareciam em duas linhas, passam a aparecer numa linha só, com os totais somados; o mesmo vale para o grupo. Para negócios sem conta, o nome vem da união das campanhas e grupos de todas as contas conectadas, e isso muda só a aba "Resultados no CRM". Nenhuma configuração é necessária.

Contribuição de @DevZcastle (#5807).
