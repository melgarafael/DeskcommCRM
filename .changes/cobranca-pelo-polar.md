---
impacto: capacidade_nova
secao: adicionado
titulo: A cobrança dos seus clientes aceita o Polar, com cartão em dólar
---
Em Cobrança › Conexão, o campo Provedor ganhou o **Polar**, para quem vende a empresas fora do Brasil e cobra em dólar. Conecta-se com o token de organização do Polar (`polar_oat_`) e um campo **Ambiente** (Sandbox ou Produção), porque os dois tokens começam igual. O sistema cadastra sozinho o aviso de pagamento no Polar, cria um produto privado por plano no primeiro «Assinar», leva o teste grátis do plano como período de teste do Polar e abre o portal do cliente do Polar em «Gerenciar pagamento». Com o Polar conectado, só se cria plano em dólar. A troca de plano vale na renovação seguinte, e com um link de pagamento em aberto a troca espera ele ser pago ou vencer (24 h), porque o Polar não expira link pela API. Não há nada a fazer na VPS além de atualizar; quem não usa o Polar não vê diferença. Crédito: @jmpo
