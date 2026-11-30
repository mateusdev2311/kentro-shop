import type { Abertura, PagamentoNaEntrega, Sessao } from '../tipos';

// O comprovante do totem (não fiscal) em dados: a mesma informação vira a página de impressão (modo navegador) ou
// os comandos ESC/POS da impressora térmica (USB, serial, Bluetooth).

export interface Comprovante {
  loja: string;
  totem: string;
  emitidoEm: string;
  numero: string;
  cliente: string;
  itens: { descricao: string; valor: number }[];
  total: number;
  pagamento: string;
  retirada: string;
}

const FORMAS: Record<PagamentoNaEntrega['forma'], string> = { dinheiro: 'Dinheiro', cartao: 'Cartão', pix: 'PIX' };

export const dataHora = (d = new Date()) =>
  d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function montarComprovante(sessao: Sessao, abertura: Abertura, emitidoEm = dataHora()): Comprovante {
  return {
    loja: abertura.tema.nome,
    totem: abertura.totem?.nome ?? '',
    emitidoEm,
    numero: sessao.pedido?.numero ?? '',
    cliente: sessao.cliente.nome,
    itens: sessao.itens.map((i) => ({ descricao: `${i.quantidade}× ${i.nome}${i.variacaoNome ? ` (${i.variacaoNome})` : ''}`, valor: i.subtotal })),
    total: sessao.totais.total,
    pagamento: sessao.checkout?.pagamento ? FORMAS[sessao.checkout.pagamento.forma] : '',
    retirada: abertura.totem?.loja?.nome ?? '',
  };
}
