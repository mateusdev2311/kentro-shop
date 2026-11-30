import { useEffect, useState } from 'preact/hooks';
import { brl } from '../formato';
import { dataHora, montarComprovante } from '../impressao/comprovante';
import { impressoraDireta } from '../impressao/drivers';
import { comprovanteEscPos } from '../impressao/escpos';
import type { Abertura, PagamentoNaEntrega, Sessao } from '../tipos';

const FORMAS: Record<PagamentoNaEntrega['forma'], string> = { dinheiro: 'Dinheiro', cartao: 'Cartão', pix: 'PIX' };
export const SEGUNDOS_CONFIRMADO = 30;
/** Espera a tela desenhar o comprovante antes de mandar imprimir pelo navegador. */
const ESPERA_IMPRESSAO_MS = 400;

interface Props {
  sessao: Sessao;
  abertura: Abertura;
  aoNovaCompra: () => void;
  segundos?: number;
  /** Impressão pelo navegador (a página do comprovante). */
  imprimirPagina?: () => void;
}

type Situacao = 'imprimindo' | 'impresso' | 'erro';

/**
 * Pedido do totem registrado: o número para o caixa, e a tela volta ao início sozinha para o próximo cliente.
 * Com a impressão ligada no totem, o comprovante (não fiscal) sai sozinho logo que a tela aparece: pela página do
 * navegador ou direto na impressora térmica (ESC/POS por USB, serial ou Bluetooth).
 */
export function ConfirmadoTotem({ sessao, abertura, aoNovaCompra, segundos = SEGUNDOS_CONFIRMADO, imprimirPagina = () => window.print?.() }: Props) {
  const [restam, setRestam] = useState(segundos);
  const [emitidoEm] = useState(() => dataHora());
  const impressao = abertura.totem?.impressao ?? null;
  const direta = impressao ? impressoraDireta(impressao.modo) : null;
  const [situacao, setSituacao] = useState<Situacao>('imprimindo');
  const comprovante = montarComprovante(sessao, abertura, emitidoEm);

  useEffect(() => {
    if (restam <= 0) return aoNovaCompra();
    const t = setTimeout(() => setRestam(restam - 1), 1000);
    return () => clearTimeout(t);
  }, [restam]);

  async function imprimir() {
    if (!impressao) return;
    if (!direta) {
      imprimirPagina();
      setSituacao('impresso');
      return;
    }
    setSituacao('imprimindo');
    try {
      await direta.enviar(comprovanteEscPos(comprovante, impressao.papelMm));
      setSituacao('impresso');
    } catch {
      setSituacao('erro');
    }
  }

  // Automática: sai sozinha assim que o pedido é confirmado, sem o cliente tocar em nada.
  useEffect(() => {
    if (!impressao) return;
    const t = setTimeout(() => void imprimir(), direta ? 0 : ESPERA_IMPRESSAO_MS);
    return () => clearTimeout(t);
  }, []);

  const numero = sessao.pedido?.numero;
  const pagamento = sessao.checkout?.pagamento;
  const semPapel = !!impressao && situacao === 'erro';
  return (
    <div class="carrinho confirmado totem-confirmado">
      <div class="selo-ok" aria-hidden="true">
        ✓
      </div>
      {numero ? (
        <>
          <p class="totem-numero-rotulo">Seu pedido</p>
          <p class="totem-numero" id="carrinho-titulo">
            nº {numero}
          </p>
        </>
      ) : (
        <h2 id="carrinho-titulo">Pedido enviado!</h2>
      )}
      <p class="totem-instrucao">
        {impressao && !semPapel ? 'Pegue o comprovante, vá ao caixa' : 'Vá ao caixa'}, informe o número e pague <strong>{brl(sessao.totais.total)}</strong>
        {pagamento ? ` (${FORMAS[pagamento.forma]})` : ''}.
      </p>
      {semPapel && (
        <div class="erro-form" role="alert">
          Não conseguimos imprimir o comprovante. Anote o número do pedido{numero ? ` (nº ${numero})` : ''} ou chame um atendente.
        </div>
      )}
      <div class="resumo-lista">
        {sessao.itens.map((i) => (
          <div key={`${i.produtoId}|${i.variacaoId ?? ''}`}>
            <span>
              {i.quantidade}× {i.nome}
              {i.variacaoNome ? ` (${i.variacaoNome})` : ''}
            </span>
            <span>{brl(i.subtotal)}</span>
          </div>
        ))}
      </div>
      <button type="button" class="botao primario largo" onClick={aoNovaCompra}>
        Fazer outro pedido
      </button>
      {impressao && (
        <button type="button" class="botao largo" disabled={situacao === 'imprimindo' && !!direta} onClick={() => void imprimir()}>
          {semPapel ? 'Tentar imprimir de novo' : 'Imprimir o comprovante de novo'}
        </button>
      )}
      <p class="dica" style={{ textAlign: 'center' }}>
        A tela volta ao início em {restam} {restam === 1 ? 'segundo' : 'segundos'}.
      </p>

      {impressao && !direta && (
        // Modo navegador: só aparece no papel. Não é o cupom fiscal: esse sai no caixa.
        <div class={`comprovante${impressao.papelMm === 58 ? ' papel-58' : ''}`} aria-hidden="true">
          <p class="comprovante-loja">{comprovante.loja}</p>
          <p>Autoatendimento · {comprovante.totem}</p>
          <p>{comprovante.emitidoEm}</p>
          <hr />
          <p class="comprovante-rotulo">PEDIDO</p>
          <p class="comprovante-numero">{comprovante.numero ? `nº ${comprovante.numero}` : '—'}</p>
          {comprovante.cliente && <p class="comprovante-cliente">{comprovante.cliente}</p>}
          <hr />
          {comprovante.itens.map((i, n) => (
            <div class="comprovante-item" key={n}>
              <span>{i.descricao}</span>
              <span>{brl(i.valor)}</span>
            </div>
          ))}
          <hr />
          <div class="comprovante-item comprovante-total">
            <span>TOTAL</span>
            <span>{brl(comprovante.total)}</span>
          </div>
          {comprovante.pagamento && <p>Pagamento no caixa: {comprovante.pagamento}</p>}
          {comprovante.retirada && <p>Retirada: {comprovante.retirada}</p>}
          <hr />
          <p class="comprovante-aviso">Apresente este comprovante no caixa.</p>
          <p class="comprovante-aviso">Não é documento fiscal.</p>
        </div>
      )}
    </div>
  );
}
