/**
 * AGENDA das campanhas do Multi-inbox: quando começar e em que ritmo.
 *
 * O CRM roda 24 h na VPS, então a campanha pode ser montada à noite e começar
 * sozinha às 7h, quando o comércio abre. O motor já sabe esperar (`agendarAcao` +
 * `promoverAgendadas`); aqui ficam só as contas da tela, no horário de Brasília
 * (sem horário de verão desde 2019: sempre UTC−3).
 */

const OFFSET_BRASILIA_MS = 3 * 60 * 60 * 1000;

/** Hora e minuto em Brasília de um instante. */
export function horaEmBrasilia(d: Date): { h: number; m: number; dia: string } {
  const local = new Date(d.getTime() - OFFSET_BRASILIA_MS);
  return { h: local.getUTCHours(), m: local.getUTCMinutes(), dia: local.toISOString().slice(0, 10) };
}

/** O instante de `dia` (AAAA-MM-DD) às `h:m` em Brasília. */
export function instanteEmBrasilia(dia: string, h: number, m: number): Date {
  const [a, mes, d] = dia.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(a, mes - 1, d, h, m) + OFFSET_BRASILIA_MS);
}

/** A próxima vez que o relógio de Brasília marca `h:m` (hoje, se ainda não passou; senão amanhã). */
export function proximaOcorrencia(h: number, m: number, agora: Date): Date {
  const { dia } = horaEmBrasilia(agora);
  const hoje = instanteEmBrasilia(dia, h, m);
  if (hoje.getTime() > agora.getTime() + 60_000) return hoje;
  return new Date(hoje.getTime() + 86_400_000);
}

/** "hoje às 13:00", "amanhã às 07:00" ou "qua., 26/11 às 07:00". */
export function descreverQuando(quando: Date, agora: Date): string {
  const q = horaEmBrasilia(quando);
  const hoje = horaEmBrasilia(agora).dia;
  const amanha = horaEmBrasilia(new Date(agora.getTime() + 86_400_000)).dia;
  const hora = `${String(q.h).padStart(2, "0")}:${String(q.m).padStart(2, "0")}`;
  if (q.dia === hoje) return `hoje às ${hora}`;
  if (q.dia === amanha) return `amanhã às ${hora}`;
  // dd/mm do dia em Brasília, montado à mão: o fuso da agenda é fixo, e o idioma
  // da data não pode ficar preso a um só (`useTagDeIdioma` é de componente).
  const data = `${q.dia.slice(8, 10)}/${q.dia.slice(5, 7)}`;
  return `${data} às ${hora}`;
}

/** Quanto falta, curto: "faltam 6 h 20 min". */
export function quantoFalta(quando: Date, agora: Date): string {
  const min = Math.max(0, Math.round((quando.getTime() - agora.getTime()) / 60000));
  if (min < 60) return `faltam ${min} min`;
  const h = Math.floor(min / 60);
  const resto = min % 60;
  if (h >= 48) return `faltam ${Math.round(h / 24)} dias`;
  return resto ? `faltam ${h} h ${resto} min` : `faltam ${h} h`;
}

/** A janela de envio padrão de cada número (7h–22h): fora dela a campanha espera a janela abrir. */
export const JANELA_PADRAO = { inicio: 7, fim: 22 };
export function foraDaJanela(h: number): boolean {
  return h < JANELA_PADRAO.inicio || h >= JANELA_PADRAO.fim;
}

/** Ritmos prontos: o intervalo entre um lead e o próximo, sorteado entre o mínimo e o máximo. */
export const RITMOS = [
  { id: "calmo", nome: "Calmo", min: 6, max: 12, dica: "Mais seguro para os números. Recomendado." },
  { id: "moderado", nome: "Moderado", min: 3, max: 7, dica: "Equilíbrio entre volume e segurança." },
  { id: "rapido", nome: "Rápido", min: 2, max: 4, dica: "Só para números antigos e aquecidos." },
] as const;
export type IdDoRitmo = (typeof RITMOS)[number]["id"] | "personalizado";

/** Quantos leads o ritmo alcança por hora, em média (para a tela explicar o que significa). */
export function leadsPorHora(minMin: number, maxMin: number): number {
  const media = (minMin + maxMin) / 2;
  return media > 0 ? Math.round((60 / media) * 10) / 10 : 0;
}

/** Os intervalos da tela (minutos) no formato da campanha (segundos), dentro dos limites aceitos. */
export function intervaloEmSegundos(minMin: number, maxMin: number): { min: number; max: number } | null {
  if (!Number.isFinite(minMin) || !Number.isFinite(maxMin) || minMin <= 0 || maxMin < minMin) return null;
  const min = Math.round(minMin * 60);
  const max = Math.round(maxMin * 60);
  if (max > 86_400) return null;
  return { min, max };
}

/**
 * Como `n` leads se dividem entre os números, pela meta diária de cada um: quanto
 * cada número aborda no total, quanto no primeiro dia e em quantos dias a
 * campanha termina. A divisão é proporcional à meta (maiores restos), igual ao
 * motor, que reparte pela proporção da meta.
 */
export function dividirLeads(n: number, metas: readonly { id: string; meta: number }[]): {
  porNumero: { id: string; total: number; primeiroDia: number }[];
  dias: number;
} {
  const validas = metas.filter((m) => m.meta > 0);
  const soma = validas.reduce((s, m) => s + m.meta, 0);
  if (n <= 0 || soma === 0) return { porNumero: validas.map((m) => ({ id: m.id, total: 0, primeiroDia: 0 })), dias: 0 };
  const repartir = (quanto: number) => {
    const brutos = validas.map((m) => (quanto * m.meta) / soma);
    const base = brutos.map(Math.floor);
    let resto = quanto - base.reduce((s, v) => s + v, 0);
    const ordem = brutos.map((b, i) => ({ i, f: b - Math.floor(b) })).sort((a, b) => b.f - a.f || a.i - b.i);
    for (const { i } of ordem) {
      if (resto <= 0) break;
      base[i]! += 1;
      resto--;
    }
    return base;
  };
  const totais = repartir(n);
  const primeiro = repartir(Math.min(n, soma)).map((v, i) => Math.min(v, validas[i]!.meta));
  return {
    porNumero: validas.map((m, i) => ({ id: m.id, total: totais[i]!, primeiroDia: primeiro[i]! })),
    dias: Math.ceil(n / soma),
  };
}

/**
 * Quando a campanha deve acabar (pedido de 27/11/2026). Simula o calendário que a
 * rodada segue: UMA mensagem a cada `mediaMin` somando todos os números, no máximo
 * `porDia` por dia (soma das metas) e, sem `semJanela`, só dentro da janela 7h–22h
 * de Brasília — fora dela, ou com a meta do dia batida, pula para as 7h seguintes.
 * É estimativa: o intervalo real é sorteado na faixa, e número fora do ar atrasa.
 */
export function estimarTermino(entrada: {
  inicio: Date;
  leads: number;
  porDia: number;
  mediaMin: number;
  semJanela: boolean;
}): { fim: Date; dias: number } | null {
  const { leads, porDia, mediaMin, semJanela } = entrada;
  if (leads <= 0 || porDia <= 0 || !(mediaMin > 0)) return null;
  const passo = mediaMin * 60_000;
  const abreDia = (dia: string) => instanteEmBrasilia(dia, JANELA_PADRAO.inicio, 0);
  const proximoDia = (d: Date) => abreDia(horaEmBrasilia(new Date(d.getTime() + 86_400_000)).dia);
  const dentro = (d: Date) => semJanela || !foraDaJanela(horaEmBrasilia(d).h);
  let t = entrada.inicio;
  if (!dentro(t)) t = horaEmBrasilia(t).h < JANELA_PADRAO.inicio ? abreDia(horaEmBrasilia(t).dia) : proximoDia(t);
  let diaAtual = horaEmBrasilia(t).dia;
  let noDia = 0;
  let dias = 1;
  let ultimo = t;
  for (let k = 0; k < leads; k++) {
    if (noDia >= porDia || !dentro(t)) {
      t = proximoDia(t);
      noDia = 0;
    }
    const dia = horaEmBrasilia(t).dia;
    if (dia !== diaAtual) {
      diaAtual = dia;
      dias++;
      noDia = 0;
    }
    ultimo = t;
    noDia++;
    t = new Date(t.getTime() + passo);
  }
  return { fim: ultimo, dias };
}
