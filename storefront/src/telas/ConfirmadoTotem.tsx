import { useEffect, useState } from 'preact/hooks';
import { brl } from '../formato';
import type { Abertura, PagamentoNaEntrega, Sessao } from '../tipos';

const FORMAS: Record<PagamentoNaEntrega['forma'], string> = { dinheiro: 'Dinheiro', cartao: 'Cartão', pix: 'PIX' };
export const SEGUNDOS_CONFIRMADO = 30;
/** Espera a tela desenhar o comprovante antes de mandar imprimir. */
const ESPERA_IMPRESSAO_MS = 400;

interface Props {
  sessao: Sessao;
  abertura: Abertura;
  aoNovaCompra: () => void;
  segundos?: number;
  imprimir?: () => void;
}

const agora = () =>
  new Date().toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * Pedido do totem registrado: o número para o caixa, e a tela volta ao início sozinha para o próximo cliente.
 * Com a impressão ligada no totem, sai o comprovante (não fiscal) para o cliente levar ao caixa.
 */
export function ConfirmadoTotem({ sessao, abertura, aoNovaCompra, segundos = SEGUNDOS_CONFIRMADO, imprimir = () => window.print?.() }: Props) {
  const [restam, setRestam] = useState(segundos);
  const [emitidoEm] = useState(agora);
  const comImpressao = !!abertura.totem?.imprimir;

  useEffect(() => {
    if (restam <= 0) return aoNovaCompra();
    const t = setTimeout(() => setRestam(restam - 1), 1000);
    return () => clearTimeout(t);
  }, [restam]);

  useEffect(() => {
    if (!comImpressao) return;
    const t = setTimeout(imprimir, ESPERA_IMPRESSAO_MS);
    return () => clearTimeout(t);
  }, []);

  const numero = sessao.pedido?.numero;
  const pagamento = sessao.checkout?.pagamento;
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
        {comImpressao ? 'Pegue o comprovante, vá ao caixa' : 'Vá ao caixa'}, informe o número e pague <strong>{brl(sessao.totais.total)}</strong>
        {pagamento ? ` (${FORMAS[pagamento.forma]})` : ''}.
      </p>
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
      {comImpressao && (
        <button type="button" class="botao largo" onClick={imprimir}>
          Imprimir o comprovante de novo
        </button>
      )}
      <p class="dica" style={{ textAlign: 'center' }}>
        A tela volta ao início em {restam} {restam === 1 ? 'segundo' : 'segundos'}.
      </p>

      {comImpressao && (
        // Só aparece no papel (80 mm). Não é o cupom fiscal: esse sai no caixa.
        <div class="comprovante" aria-hidden="true">
          <p class="comprovante-loja">{abertura.tema.nome}</p>
          <p>Autoatendimento · {abertura.totem!.nome}</p>
          <p>{emitidoEm}</p>
          <hr />
          <p class="comprovante-rotulo">PEDIDO</p>
          <p class="comprovante-numero">{numero ? `nº ${numero}` : '—'}</p>
          {sessao.cliente.nome && <p class="comprovante-cliente">{sessao.cliente.nome}</p>}
          <hr />
          {sessao.itens.map((i) => (
            <div class="comprovante-item" key={`${i.produtoId}|${i.variacaoId ?? ''}`}>
              <span>
                {i.quantidade}× {i.nome}
                {i.variacaoNome ? ` (${i.variacaoNome})` : ''}
              </span>
              <span>{brl(i.subtotal)}</span>
            </div>
          ))}
          <hr />
          <div class="comprovante-item comprovante-total">
            <span>TOTAL</span>
            <span>{brl(sessao.totais.total)}</span>
          </div>
          {pagamento && <p>Pagamento no caixa: {FORMAS[pagamento.forma]}</p>}
          {abertura.totem?.loja && <p>Retirada: {abertura.totem.loja.nome}</p>}
          <hr />
          <p class="comprovante-aviso">Apresente este comprovante no caixa.</p>
          <p class="comprovante-aviso">Não é documento fiscal.</p>
        </div>
      )}
    </div>
  );
}
