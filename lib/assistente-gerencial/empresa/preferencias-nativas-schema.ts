export const telasDePreferencias = {
  cor_por_canal: "/app/settings/notifications",
  duplicados_por_nome: "/app/settings/atendimento",
  telefone_ficha_vazia: "/app/settings/atendimento",
  nome_informado: "/app/settings/atendimento",
  aviso_transferencia: "/app/ai/cases/avisos",
  nome_na_transferencia: "/app/ai/cases/avisos",
  origem_por_horario: "/app/settings/conversoes",
  bloqueio_chamadas: "/app/settings/security",
  aviso_peso_memoria_tokens: "/app/ai/memory",
} as const;
export type ChaveDePreferencia = keyof typeof telasDePreferencias;
export const camposDePreferencias = {
  cor_por_canal: {
    grupo: "cor_por_canal",
    chave: "valor",
    titulo: "Mostrar avisos na cor de cada canal",
    limites: null,
  },
  duplicados_por_nome: {
    grupo: "duplicados_por_nome",
    chave: "valor",
    titulo: "Sugerir contatos duplicados pelo nome sem mesclar",
    limites: null,
  },
  telefone_ficha_vazia: {
    grupo: "telefone_ficha_vazia",
    chave: "valor",
    titulo: "Preencher fichas sem telefone com o número informado pelo cliente",
    limites: null,
  },
  nome_informado: {
    grupo: "nome_informado",
    chave: "valor",
    titulo: "Usar o nome informado pelo cliente no atendimento",
    limites: null,
  },
  aviso_transferencia: {
    grupo: "aviso_transferencia",
    chave: "valor",
    titulo: "Enviar aviso nas próximas transferências pelo WhatsApp",
    limites: null,
  },
  nome_na_transferencia: {
    grupo: "nome_na_transferencia",
    chave: "valor",
    titulo: "Incluir nome no aviso de transferência",
    limites: null,
  },
  origem_por_horario: {
    grupo: "origem_por_horario",
    chave: "valor",
    titulo: "Deduzir a origem do site pelo horário do clique",
    limites: null,
  },
  bloqueio_chamadas: {
    grupo: "bloqueio_chamadas",
    chave: "valor",
    titulo: "Bloquear chamadas recebidas pela empresa",
    limites: null,
  },
  aviso_peso_memoria_tokens: {
    grupo: "aviso_peso_memoria_tokens",
    chave: "valor",
    titulo: "Avisar sobre o tamanho da memória da IA em tokens",
    limites: [100, 50000],
  },
} as const;
export function nativa(g: string): g is ChaveDePreferencia {
  return Object.hasOwn(telasDePreferencias, g);
}
