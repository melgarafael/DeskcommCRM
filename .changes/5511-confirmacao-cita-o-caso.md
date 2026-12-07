---
impacto: capacidade_nova
secao: adicionado
titulo: A confirmação do comando pelo WhatsApp diz de qual caso está falando
---

Quem responde um caso pelo número interno de avisos recebia sempre a mesma frase — "Recebido. A IA vai seguir com o cliente." —, sem saber a qual dos casos abertos aquela orientação tinha sido aplicada. Agora a confirmação nomeia o contexto mínimo para reconhecer o caso: o cliente e o assunto (o título do negócio; o título do caso quando não há negócio). No pedido de informação a frase correspondente também muda de tom — "Pedido de informação registrado no caso de … . A IA vai perguntar ao cliente." —, para não confundir orientação registrada com pergunta a ser feita.

A frase continua dizendo o que o CRM sabe naquele instante. `accepted` confirma que a orientação foi REGISTRADA; não é prova de entrega ao cliente, e a mensagem não afirma que ele foi avisado — quem entrega é a retomada da IA, depois. O cliente entra pelo primeiro nome de gente (a mesma regra das telas, que recusa identificador técnico como `@lid` ou "Contato 5511…"), e o assunto pelo título do negócio. Os dois passam pela mesma limpeza do aviso de caso e saem com até 48 caracteres.

Sem contexto legível — caso sem negócio com título, contato sem nome, embed que a versão do banco não conhece ou leitura que falha — a confirmação volta à frase genérica de antes. O ritmo anti-banimento, o dedupe e a decisão já aceita não dependem da confirmação: se ela não sai, a orientação continua registrada e a retomada não roda de novo. Nenhuma tabela nova, nenhuma migração, nenhuma configuração a ligar.
