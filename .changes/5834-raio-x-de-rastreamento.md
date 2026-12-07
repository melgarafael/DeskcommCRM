---
impacto: capacidade_nova
secao: adicionado
titulo: Conversões › Diagnóstico mostra o raio-x de rastreamento dos leads que acabaram de chegar
---

Quem anuncia no Google ou na Meta não tinha como ver, sem abrir lead por lead, se o clique e a campanha estavam chegando ao CRM. Agora a aba **Diagnóstico** de Configurações › Conversões (só para quem administra a organização) mostra os 20 leads mais recentes que entraram por WhatsApp ou webhook, com um semáforo por lead: **verde** quando o clique e a campanha chegaram, **amarelo** quando falta uma parte — anúncio rodando sem sufixo de URL, UTM sem clique, origem inferida pelo horário, ou conta do Google ausente quando há destino de venda do Google ligado — e **vermelho** quando não chegou rastreamento nenhum. O semáforo usa as mesmas regras do envio de conversões: macro não resolvida, como `{gclid}` ou `{campaignid}`, não conta como parâmetro recebido, e a conta do clique só conta pela chave `google_customer_id` válida. A tela só lê; nada é gravado nem enviado.

Contribuição de @DevZcastle (#5834).
