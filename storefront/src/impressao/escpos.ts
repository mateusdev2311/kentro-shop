import { brl } from '../formato';
import type { Comprovante } from './comprovante';

// Comandos ESC/POS: o "idioma" das impressoras térmicas de cupom (Epson, Elgin, Bematech, Daruma, Tanca, Knup e as
// portáteis Bluetooth). Só o básico que todas entendem: iniciar, alinhar, negrito, tamanho, avançar e cortar.
// O texto vai sem acento (ASCII): cada fabricante usa uma tabela de caracteres diferente para os acentos, e um
// comprovante sem acento é melhor que um com símbolos trocados.

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

/** Colunas de texto por largura de papel (fonte padrão). */
export const COLUNAS: Record<number, number> = { 58: 32, 80: 48 };

/** Texto para a impressora: sem acento e só caracteres ASCII imprimíveis. */
export function semAcento(texto: string): string {
  return texto
    .replace(/[  ]/g, ' ') // o espaço do "R$ 10,00" formatado não é o espaço comum
    .replace(/×/g, 'x')
    .replace(/[·•]/g, '-')
    .replace(/[º°]/g, 'o')
    .replace(/[—–]/g, '-')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7e]/g, '?');
}

/** Quebra o texto em linhas de até `largura` caracteres, sem cortar palavras (a não ser as maiores que a linha). */
export function quebrar(texto: string, largura: number): string[] {
  const linhas: string[] = [];
  let atual = '';
  for (const palavra of texto.split(/\s+/).filter(Boolean)) {
    for (let p = palavra; p; ) {
      const pedaco = p.slice(0, largura);
      p = p.slice(largura);
      if (!atual) atual = pedaco;
      else if (atual.length + 1 + pedaco.length <= largura) atual += ` ${pedaco}`;
      else {
        linhas.push(atual);
        atual = pedaco;
      }
    }
  }
  if (atual) linhas.push(atual);
  return linhas.length ? linhas : [''];
}

/** Descrição à esquerda e valor à direita; a descrição longa quebra e o valor fica na última linha. */
export function colunas(esquerda: string, direita: string, largura: number): string[] {
  const linhas = quebrar(esquerda, largura - direita.length - 1);
  const ultima = linhas.pop()!;
  return [...linhas, ultima + ' '.repeat(largura - ultima.length - direita.length) + direita];
}

class Bytes {
  private readonly partes: number[] = [];
  cmd(...b: number[]) {
    this.partes.push(...b);
    return this;
  }
  linha(texto = '') {
    for (const c of semAcento(texto)) this.partes.push(c.charCodeAt(0));
    this.partes.push(LF);
    return this;
  }
  centro() {
    return this.cmd(ESC, 0x61, 1);
  }
  esquerda() {
    return this.cmd(ESC, 0x61, 0);
  }
  negrito(ligado: boolean) {
    return this.cmd(ESC, 0x45, ligado ? 1 : 0);
  }
  /** 0 = normal; 0x11 = altura e largura dobradas. */
  tamanho(n: number) {
    return this.cmd(GS, 0x21, n);
  }
  pronto(): Uint8Array {
    return Uint8Array.from(this.partes);
  }
}

/** O comprovante do totem em ESC/POS, pronto para mandar à impressora (corta o papel no fim). */
export function comprovanteEscPos(c: Comprovante, papelMm = 80): Uint8Array {
  const largura = COLUNAS[papelMm] ?? COLUNAS[80];
  const tracos = '-'.repeat(largura);
  const b = new Bytes().cmd(ESC, 0x40); // reinicia a impressora (fonte, alinhamento e tamanho padrão)

  b.centro().negrito(true);
  for (const l of quebrar(c.loja, largura)) b.linha(l);
  b.negrito(false);
  for (const l of quebrar(`Autoatendimento - ${c.totem}`, largura)) b.linha(l);
  b.linha(c.emitidoEm).esquerda().linha(tracos);

  b.centro().linha('PEDIDO').tamanho(0x11).negrito(true).linha(c.numero ? `No ${c.numero}` : '-').tamanho(0);
  if (c.cliente) for (const l of quebrar(c.cliente, largura)) b.linha(l);
  b.negrito(false).esquerda().linha(tracos);

  for (const item of c.itens) for (const l of colunas(item.descricao, brl(item.valor), largura)) b.linha(l);
  b.linha(tracos).negrito(true);
  for (const l of colunas('TOTAL', brl(c.total), largura)) b.linha(l);
  b.negrito(false);
  const paragrafo = (texto: string) => {
    for (const l of quebrar(texto, largura)) b.linha(l);
  };
  if (c.pagamento) paragrafo(`Pagamento no caixa: ${c.pagamento}`);
  if (c.retirada) paragrafo(`Retirada: ${c.retirada}`);
  b.linha(tracos).centro();
  paragrafo('Apresente este comprovante no caixa.');
  paragrafo('Nao e documento fiscal.');

  // Avança o papel até passar da lâmina e corta (corte parcial; impressora sem guilhotina ignora).
  return b.cmd(ESC, 0x64, 4).cmd(GS, 0x56, 0x42, 0x00).pronto();
}
