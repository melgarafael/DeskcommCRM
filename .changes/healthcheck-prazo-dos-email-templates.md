---
impacto: nada_mudou
secao: corrigido
titulo: O diagnóstico termina mesmo se o modelo de e-mail do Supabase próprio parar de responder
---
O healthcheck continua até a verificação de TLS e devolve o estado do app quando a consulta do modelo de e-mail trava. Se o Docker demorar demais para listar ou inspecionar os contêineres, o diagnóstico avisa que a consulta ficou incompleta. Crédito: @samirhvbr.
