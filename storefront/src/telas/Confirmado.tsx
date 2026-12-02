import { brl } from '../formato';
import { t } from '../i18n';
import { precos } from '../precos';
import type { PagamentoNaEntrega, Sessao } from '../tipos';

const formas = (): Record<PagamentoNaEntrega['forma'], string> => ({ dinheiro: t('Dinheiro'), cartao: t('Cartão'), pix: t('PIX') });

/** "Dinheiro na entrega (troco para R$ 100,00)". */
function textoDoPagamento(p: PagamentoNaEntrega, tipo: 'entrega' | 'retirada'): string {
  const forma = formas()[p.forma];
  const base = tipo === 'entrega' ? t('{forma} na entrega', { forma }) : t('{forma} na retirada', { forma });
  return p.trocoPara ? `${base} ${t('(troco para {valor})', { valor: brl(p.trocoPara) })}` : base;
}

export function Confirmado({ sessao }: { sessao: Sessao }) {
  const c = sessao.checkout;
  const comPreco = precos.visiveis();
  const destino =
    c?.tipo === 'entrega'
      ? `${c.entrega.rua}, ${c.entrega.numero} — ${c.entrega.bairro}, ${c.entrega.cidade}/${c.entrega.estado}`
      : c?.tipo === 'retirada'
        ? `${c.loja.nome} — ${c.loja.endereco}`
        : '';
  const frete = sessao.totais.frete;
  // Pedido criado na loja: falta só o pagamento, no checkout da própria loja.
  const pagar = sessao.pedido?.url;
  // Pedido que entrou direto no sistema da loja, pago ao receber.
  const naLoja = !pagar && sessao.pedido ? sessao.pedido.numero : '';
  return (
    <div class="carrinho confirmado">
      <div class="selo-ok" aria-hidden="true">
        ✓
      </div>
      <h2 id="carrinho-titulo">
        {pagar
          ? t('Pedido nº {numero} criado!', { numero: sessao.pedido!.numero })
          : naLoja
            ? t('Pedido nº {numero} recebido pela loja!', { numero: naLoja })
            : comPreco
              ? t('Pedido enviado!')
              : t('Pedido de orçamento enviado!')}
      </h2>
      <p>
        {pagar
          ? t('Falta só o pagamento. Ele é feito no site da loja, com segurança; o atendente acompanha tudo pelo WhatsApp.')
          : naLoja
            ? t('A loja já recebeu seu pedido e vai separar os produtos. O atendente acompanha tudo pelo WhatsApp.')
            : comPreco
            ? t('Recebemos seu pedido. Um atendente vai conferir estoque, prazo e pagamento e confirmar tudo com você no WhatsApp.')
            : t('Recebemos sua lista. Um atendente vai preparar os valores e o frete e enviar para você no WhatsApp.')}
      </p>
      {pagar && (
        <a class="botao primario largo pagar" href={pagar} target="_blank" rel="noopener">
          {t('Pagar o pedido')}
        </a>
      )}
      <div class="resumo-lista">
        {sessao.itens.map((i) => (
          <div key={`${i.produtoId}|${i.variacaoId ?? ''}`}>
            <span>
              {i.quantidade}× {i.nome}
              {i.variacaoNome ? ` (${i.variacaoNome})` : ''}
            </span>
            {comPreco && <span>{brl(i.subtotal)}</span>}
          </div>
        ))}
        {comPreco && c?.tipo === 'entrega' && (
          <div>
            <span>{t('Entrega')}</span>
            <span>{frete === null ? t('a combinar') : frete === 0 ? t('Grátis') : brl(frete)}</span>
          </div>
        )}
        {comPreco && (
          <div>
            <span>
              <strong>{t('Total')}</strong>
            </span>
            <span>
              <strong>{brl(sessao.totais.total)}</strong>
            </span>
          </div>
        )}
        {destino && (
          <div>
            <span>{c?.tipo === 'entrega' ? t('Entregar em') : t('Retirar em')}</span>
            <span style={{ textAlign: 'right' }}>{destino}</span>
          </div>
        )}
        {c?.pagamento && (
          <div>
            <span>{t('Pagamento')}</span>
            <span style={{ textAlign: 'right' }}>{textoDoPagamento(c.pagamento, c.tipo)}</span>
          </div>
        )}
      </div>
      <p style={{ marginTop: '16px' }}>{t('Você já pode voltar para a conversa no WhatsApp.')}</p>
    </div>
  );
}
