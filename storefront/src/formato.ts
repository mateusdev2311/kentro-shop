// Formatação e contas do catálogo (só exibição: preço e total de verdade vêm do servidor).

import { t } from './i18n';

export function brl(valor: number): string {
  return Number(valor || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function num(valor: number): string {
  return Number(valor || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}

// No idioma da tela: os nomes são lidos a cada chamada (o idioma é definido na abertura do link).
const UNIDADES: Record<string, () => [string, string]> = {
  CX: () => [t('caixa'), t('caixas')],
  SC: () => [t('saco'), t('sacos')],
  UN: () => [t('unidade'), t('unidades')],
  KIT: () => [t('kit'), t('kits')],
  RL: () => [t('rolo'), t('rolos')],
  PC: () => [t('peça'), t('peças')],
  KG: () => ['kg', 'kg'],
  LT: () => [t('lata'), t('latas')],
  PCT: () => [t('pacote'), t('pacotes')],
  M2: () => ['m²', 'm²'],
};
// Gênero da unidade (o mesmo em português e espanhol: caixa/caja, unidade/unidad, peça/pieza, lata).
const FEMININAS = new Set(['CX', 'UN', 'PC', 'LT']);

export function unidade(sigla: string, quantidade: number): string {
  const nomes = UNIDADES[String(sigla).toUpperCase()]?.() ?? [String(sigla).toLowerCase(), String(sigla).toLowerCase()];
  return quantidade === 1 ? nomes[0] : nomes[1];
}

/** "caixa" e "unidade" são femininos: "2 caixas adicionadas". */
export function adicionado(sigla: string, quantidade: number): string {
  const s = String(sigla);
  const feminino = FEMININAS.has(s.toUpperCase()) || (!UNIDADES[s.toUpperCase()] && /^(caixa|unidade|peça|lata)/.test(s.toLowerCase()));
  const plural = quantidade > 1;
  if (feminino) return plural ? t('adicionadas') : t('adicionada');
  return plural ? t('adicionados') : t('adicionado');
}

/** 5538988887777 → (38) 98888-7777 (o número vem da Kentro com DDI). */
export function telefone(t: string): string {
  let d = String(t || '').replace(/\D/g, '');
  if (d.length >= 12 && d.startsWith('55')) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return t || '';
}

/** Máscara do CPF enquanto digita: "123.456.789-09". */
export function cpf(t: string): string {
  const d = String(t || '').replace(/\D/g, '').slice(0, 11);
  if (d.length > 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  if (d.length > 6) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  if (d.length > 3) return `${d.slice(0, 3)}.${d.slice(3)}`;
  return d;
}

/** CPF com os dígitos verificadores certos. */
export function cpfValido(t: string): boolean {
  const d = String(t || '').replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const digito = (ate: number) => {
    let soma = 0;
    for (let i = 0; i < ate; i++) soma += Number(d[i]) * (ate + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return digito(9) === Number(d[9]) && digito(10) === Number(d[10]);
}

export function cep(t: string): string {
  const d = String(t || '').replace(/\D/g, '').slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

// Arredonda antes do ceil: 14,4 / 1,44 dá 10,000000000000002 em ponto flutuante e viraria 11.
const teto = (x: number) => Math.ceil(Number(x.toFixed(6)));

/** Caixas para cobrir a área (com 10% de perda opcional). */
export function caixasParaArea(area: number, m2PorCaixa: number, perda: boolean): number {
  if (!(area > 0) || !(m2PorCaixa > 0)) return 0;
  return teto((area * (perda ? 1.1 : 1)) / m2PorCaixa);
}

/** Quantidade de um "compre junto" (argamassa, rejunte…) para a metragem escolhida. */
export function quantidadeSugerida(m2Total: number, rendimentoM2: number | undefined): number {
  if (!(m2Total > 0) || !rendimentoM2 || !(rendimentoM2 > 0)) return 1;
  return Math.max(1, teto(m2Total / rendimentoM2));
}

export function primeiroNome(nome: string): string {
  return String(nome || '').trim().split(/\s+/)[0] ?? '';
}

/** Marcador da imagem ausente: "Porcelanato Bege" → "PB". */
export function iniciais(nome: string): string {
  return (
    String(nome || '')
      .split(/\s+/)
      .filter((p) => /^[\p{L}\d]/u.test(p) && p.length > 2)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join('') || '?'
  );
}
