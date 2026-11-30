import { colunas, comprovanteEscPos, quebrar, semAcento } from '../../../storefront/src/impressao/escpos';

// Comprovante do totem em ESC/POS (impressora térmica direta por USB, serial ou Bluetooth).

const COMPROVANTE = {
  loja: 'Farmácia Boa Saúde',
  totem: 'Totem da entrada',
  emitidoEm: '30/11/2026, 10:12',
  numero: '110330',
  cliente: 'Joana',
  itens: [
    { descricao: '2× Dipirona 500 mg 10 comprimidos revestidos', valor: 13.8 },
    { descricao: '1× Protetor solar FPS50', valor: 59.9 },
  ],
  total: 73.7,
  pagamento: 'Cartão',
  retirada: 'Rede Biomax - Centro',
};

const texto = (bytes: Uint8Array) => String.fromCharCode(...bytes);
/** As linhas impressas, sem os comandos (ESC/GS e os parâmetros não imprimíveis). */
const linhas = (bytes: Uint8Array) =>
  texto(bytes)
    .replace(/\x1b[@]|\x1b[aEd][\s\S]|\x1d![\s\S]|\x1dVB\x00/g, '')
    .split('\n');

describe('comprovante em ESC/POS', () => {
  it('texto sem acento e só ASCII (cada fabricante usa uma tabela de acentos diferente)', () => {
    expect(semAcento('Farmácia Boa Saúde · nº 2× — R$ 10,00')).toBe('Farmacia Boa Saude - no 2x - R$ 10,00');
    expect(semAcento('Emoji 😀')).toBe('Emoji ??');
  });

  it('quebra o texto em linhas da largura do papel, sem cortar palavras; valor sempre à direita', () => {
    expect(quebrar('Dipirona 500 mg 10 comprimidos', 12)).toEqual(['Dipirona 500', 'mg 10', 'comprimidos']);
    expect(quebrar('palavragrandedemais', 8)).toEqual(['palavrag', 'randedem', 'ais']);
    expect(colunas('TOTAL', 'R$ 73,70', 20)).toEqual(['TOTAL       R$ 73,70']);
    expect(colunas('2x Dipirona 500 mg 10 comprimidos', 'R$ 13,80', 24)).toEqual(['2x Dipirona 500', 'mg 10', 'comprimidos     R$ 13,80']);
  });

  it('80 mm: começa reiniciando a impressora, tem o número em destaque e termina cortando o papel', () => {
    const bytes = comprovanteEscPos(COMPROVANTE, 80);
    expect([...bytes.slice(0, 2)]).toEqual([0x1b, 0x40]);
    expect([...bytes.slice(-4)]).toEqual([0x1d, 0x56, 0x42, 0x00]);
    const t = texto(bytes);
    // Número do pedido em letra dobrada e negrito.
    expect(t).toContain('\x1d!\x11\x1bE\x01No 110330\n\x1d!\x00');
    const impressas = linhas(bytes);
    expect(impressas).toEqual(
      expect.arrayContaining([
        'Farmacia Boa Saude',
        'Autoatendimento - Totem da entrada',
        'PEDIDO',
        'No 110330',
        'Joana',
        '2x Dipirona 500 mg 10 comprimidos',
        `revestidos${' '.repeat(30)}R$ 13,80`,
        'Pagamento no caixa: Cartao',
        'Apresente este comprovante no caixa.',
        'Nao e documento fiscal.',
      ]),
    );
    expect(Math.max(...impressas.map((l) => l.length))).toBeLessThanOrEqual(48);
    expect(impressas.some((l) => /^TOTAL +R\$ 73,70$/.test(l) && l.length === 48)).toBe(true);
  });

  it('58 mm: as mesmas informações em 32 colunas', () => {
    const impressas = linhas(comprovanteEscPos(COMPROVANTE, 58));
    expect(Math.max(...impressas.map((l) => l.length))).toBeLessThanOrEqual(32);
    expect(impressas).toEqual(expect.arrayContaining(['No 110330', 'Retirada: Rede Biomax - Centro']));
    expect(impressas.some((l) => /^TOTAL +R\$ 73,70$/.test(l) && l.length === 32)).toBe(true);
  });
});
