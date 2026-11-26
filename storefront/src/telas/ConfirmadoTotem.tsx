import { useEffect, useState } from 'preact/hooks';
import { brl } from '../formato';
import type { PagamentoNaEntrega, Sessao } from '../tipos';

const FORMAS: Record<PagamentoNaEntrega['forma'], string> = { dinheiro: 'Dinheiro', cartao: 'Cartão', pix: 'PIX' };
export const SEGUNDOS_CONFIRMADO = 30;

/** Pedido do totem registrado: o número para o caixa, e a tela volta ao início sozinha para o próximo cliente. */
export function ConfirmadoTotem({ sessao, aoNovaCompra, segundos = SEGUNDOS_CONFIRMADO }: { sessao: Sessao; aoNovaCompra: () => void; segundos?: number }) {
  const [restam, setRestam] = useState(segundos);
  useEffect(() => {
    if (restam <= 0) return aoNovaCompra();
    const t = setTimeout(() => setRestam(restam - 1), 1000);
    return () => clearTimeout(t);
  }, [restam]);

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
        Vá ao caixa, informe o número e pague <strong>{brl(sessao.totais.total)}</strong>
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
      <p class="dica" style={{ textAlign: 'center' }}>
        A tela volta ao início em {restam} {restam === 1 ? 'segundo' : 'segundos'}.
      </p>
    </div>
  );
}
